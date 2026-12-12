// ==========================================
// 小智 · 离线语音识别（P5）
// ------------------------------------------------------------
// 已定产品决策（handoff §7）：语音＝离线 ASR（已装）+ 失败回退打字。
// 工具与模型：tools/asr（sherpa-onnx v2.0.1 + SenseVoice int8，Apache-2.0）。
//
// 两个必须处理的坑（tools/asr/README.md 实测记录）：
//   1) sherpa CLI **不认非 ASCII 路径**（本仓库路径含「测试」）→ 用 ASCII junction
//      指向工具目录与临时目录，只把 junction 路径传给 CLI；
//   2) 本机子进程「捕获 stdout」的管道会 EPERM（AGENTS §2.3）→ 一律把 stdout/stderr
//      重定向到文件（stdio: ['ignore', fd, fd]），跑完读文件，不用 pipe。
//
// 本模块不联网、不计费；音频与识别文本都只在本地临时目录里，结束即删。
// 音频大小 / 时长有上限（默认 12MB / 60 秒），超限直接拒绝，不做静默截断。
// ==========================================

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const { spawn } = require('child_process');
const proc = require('./proc');

const ASR_VERSION = 'assistant-asr.v1';
const APP_DIR = path.join(__dirname, '..', '..');

const TOOLS_DIR = process.env.ASR_DIR
  ? path.resolve(process.env.ASR_DIR)
  : path.join(APP_DIR, 'tools', 'asr');
// 2026-11-24：增加 Linux 支持（容器部署用）。
//   Windows 仍走原来的 win-x64-shared-MD-Release-no-tts（行为不变）；
//   Linux 走官方 linux-x64-static-no-tts：静态链接，运行时不需要 LD_LIBRARY_PATH，
//   在 slim 容器里最不容易出问题。
// 2026-12-12：加 ASR_PLATFORM 测试钩子（win / linux）。
//   目的：Windows 上也能断言 Linux 分支的路径选择与「缺二进制必须 available:false」，
//   不必等到容器里才发现问题。生产不设该变量，行为完全按 process.platform。
const FORCED_PLATFORM = String(process.env.ASR_PLATFORM || '').toLowerCase();
const PLATFORM = FORCED_PLATFORM === 'win' || FORCED_PLATFORM === 'win32'
  ? 'win32'
  : (FORCED_PLATFORM === 'linux' ? 'linux' : process.platform);
const IS_WIN = PLATFORM === 'win32';
const PLATFORM_DIR = IS_WIN ? 'sherpa-win' : 'sherpa-linux';
const PLATFORM_PKG = IS_WIN
  ? 'sherpa-onnx-v2.0.1-win-x64-shared-MD-Release-no-tts'
  : 'sherpa-onnx-v2.0.1-linux-x64-static-no-tts';
const EXE_NAME = IS_WIN ? 'sherpa-onnx-offline.exe' : 'sherpa-onnx-offline';
const BIN_DIR = path.join(TOOLS_DIR, PLATFORM_DIR, PLATFORM_PKG, 'bin');
const EXE = path.join(BIN_DIR, EXE_NAME);
const MODEL_DIR = path.join(TOOLS_DIR, 'model-sensevoice-int8');
const MODEL = path.join(MODEL_DIR, 'model.int8.onnx');
const TOKENS = path.join(MODEL_DIR, 'tokens.txt');

// ==========================================
// 2026-12-12：热进程（可选）——把模型常驻，省掉每次约 2.3s 的加载。
// 实测（Windows，9 秒英文样例）：冷启动 2.8–3.1s → 热进程 0.31–0.36s（约 8–9 倍）。
//   · 协议：连 sherpa-onnx-offline-websocket-server，先发
//     4 字节采样率 + 4 字节字节数（小端）+ float32 PCM，收一行 JSON；
//   · 默认：包里有 websocket server 就启用；ASR_WARM=0 可强制关闭；
//   · 失败（缺失/崩溃/超时）自动回退 CLI，且本进程不再重试，状态里可查。
// ==========================================
const WARM_BIN_NAME = IS_WIN
  ? 'sherpa-onnx-offline-websocket-server.exe'
  : 'sherpa-onnx-offline-websocket-server';
const WARM_BIN = path.join(BIN_DIR, WARM_BIN_NAME);
const WARM_ENABLED = String(process.env.ASR_WARM || '') === '0'
  ? false
  : (fs.existsSync(WARM_BIN) && typeof globalThis.WebSocket === 'function');

const WARM = {
  proc: null,
  link: null,
  port: 0,
  ws: null,
  chain: Promise.resolve(),
  dead: false,
  starting: null
};

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

function waitPort(port, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', () => {
        s.destroy();
        if (Date.now() > deadline) reject(new Error('热进程启动超时'));
        else setTimeout(tick, 100);
      });
    };
    tick();
  });
}

function cleanupWarm() {
  try { if (WARM.ws && WARM.ws.readyState <= 1) WARM.ws.close(); } catch (e) { /* ignore */ }
  try { if (WARM.proc) WARM.proc.kill(); } catch (e) { /* ignore */ }
  WARM.ws = null;
  WARM.proc = null;
  if (WARM.link) {
    try { fs.unlinkSync(WARM.link); } catch (e) {
      try { fs.rmdirSync(WARM.link); } catch (e2) { /* ignore */ }
    }
    WARM.link = null;
  }
}

async function startWarm() {
  if (WARM.starting) return WARM.starting;
  WARM.starting = (async () => {
    WARM.link = WARM.link || path.join(os.tmpdir(), 'xz-asr-warm-' + crypto.randomBytes(5).toString('hex'));
    try { fs.unlinkSync(WARM.link); } catch (e) { /* not exists */ }
    fs.symlinkSync(TOOLS_DIR, WARM.link, 'junction');
    const binDir = path.join(WARM.link, PLATFORM_DIR, PLATFORM_PKG, 'bin');
    const bin = path.join(binDir, WARM_BIN_NAME);
    const model = path.join(WARM.link, 'model-sensevoice-int8', 'model.int8.onnx');
    const tokens = path.join(WARM.link, 'model-sensevoice-int8', 'tokens.txt');
    WARM.port = await freePort();
    fs.mkdirSync(DATA_TMP, { recursive: true });
    WARM.proc = spawn(bin, [
      '--port=' + WARM.port,
      '--tokens=' + tokens,
      '--sense-voice-model=' + model,
      '--sense-voice-use-itn=1',
      '--num-work-threads=1',
      '--max-batch-size=1',
      '--log-file=' + path.join(DATA_TMP, 'asr-warm.log')
    ], { cwd: binDir, stdio: 'ignore', windowsHide: true });
    WARM.proc.once('exit', () => { WARM.proc = null; });
    // 子进程不阻止父进程退出（脚本/测试跑完能正常结束）；退出时由 cleanupWarm 杀掉。
    try { WARM.proc.unref(); } catch (e) { /* ignore */ }
    await waitPort(WARM.port);
  })().finally(() => { WARM.starting = null; });
  return WARM.starting;
}

// 每次请求单独建连接（约 10ms），避免空闲 WebSocket 拖住 Node 的事件循环；
// 模型仍由常驻子进程持有，省掉的正是那 2.3s 的加载。
function warmAsk(f32) {
  const run = async () => {
    if (!WARM.proc || WARM.dead) await startWarm();
    const ws = new WebSocket('ws://127.0.0.1:' + WARM.port);
    ws.binaryType = 'arraybuffer';
    const header = Buffer.alloc(8);
    header.writeUInt32LE(16000, 0);
    header.writeUInt32LE(f32.length, 4);
    const payload = Buffer.concat([header, f32]);
    try {
      const reply = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { cleanup(); reject(new Error('热进程识别超时')); }, 60000);
        function cleanup() {
          clearTimeout(timer);
          ws.removeEventListener('open', onOpen);
          ws.removeEventListener('message', onMsg);
          ws.removeEventListener('error', onErr);
        }
        function onOpen() {
          let off = 0;
          while (off < payload.length) {
            const n = Math.min(10240, payload.length - off);
            ws.send(payload.subarray(off, off + n));
            off += n;
          }
        }
        function onMsg(e) { cleanup(); resolve(String(e.data)); }
        function onErr() { cleanup(); reject(new Error('热进程连接出错')); }
        ws.addEventListener('open', onOpen);
        ws.addEventListener('message', onMsg);
        ws.addEventListener('error', onErr);
      });
      return JSON.parse(reply);
    } finally {
      try { ws.close(); } catch (e) { /* ignore */ }
    }
  };
  const p = WARM.chain.then(run, run);
  WARM.chain = p.then(() => {}, () => {});
  return p;
}

process.once('exit', cleanupWarm);

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_SECONDS = 60;
const MAX_TEXT_CHARS = 800;

const DATA_TMP = proc.TMP_DIR;

const MIME_EXT = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/flac': 'flac'
};

function status() {
  const exeOk = fs.existsSync(EXE);
  const modelOk = fs.existsSync(MODEL) && fs.existsSync(TOKENS);
  return {
    version: ASR_VERSION,
    available: exeOk && modelOk,
    engine: 'sherpa-onnx',
    model: 'sensevoice-int8',
    license: 'Apache-2.0',
    platform: PLATFORM,
    forcedPlatform: FORCED_PLATFORM || null,
    exe: exeOk ? EXE : null,
    reason: exeOk && !modelOk ? '模型文件缺失（tools/asr/model-sensevoice-int8）'
      : (!exeOk ? '未找到 sherpa-onnx（期望 ' + EXE + '；按 tools/asr/README.md 恢复）' : null),
    limits: { maxBytes: MAX_BYTES, maxSeconds: MAX_SECONDS },
    requiresNetwork: false,
    warm: {
      enabled: WARM_ENABLED,
      dead: WARM.dead,
      running: !!(WARM.proc && !WARM.dead),
      port: WARM.port || null,
      binary: fs.existsSync(WARM_BIN)
    },
    note: IS_WIN
      ? '完全离线；Windows 下路径含非 ASCII 时用 junction 兜底'
      : '完全离线；Linux 下直接使用真实路径，不需要 junction'
  };
}

function ffmpegPath() {
  const config = require('../../config');
  return config.FFMPEG_PATH;
}

function ffprobePath() {
  const config = require('../../config');
  return config.FFPROBE_PATH;
}

function stamp() {
  return Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
}

// 用 ASCII junction 把含中文的真实目录暴露成纯 ASCII 路径（Windows junction 不需要管理员权限）。
// 每次调用一个唯一链接，用完删除；并发安全。
function makeAsciiJunction(target, tag) {
  // Linux 的路径本来就是 UTF-8，sherpa 的 Linux 版没有这个限制；
  // 而且 fs.symlinkSync(..., 'junction') 是 Windows 专属类型，Linux 上会抛 EPERM。
  // 所以非 Windows 直接返回真实路径，不建链接。
  if (!IS_WIN) return target;
  const link = path.join(os.tmpdir(), `xza-${tag}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
  fs.symlinkSync(target, link, 'junction');
  return link;
}

function safeRemove(link) {
  // 非 Windows 下没有创建过 junction（见上一个函数），这里必须直接返回，
  // 否则会把真实目录（tools/asr 或 data/tmp）删掉。
  if (!IS_WIN) return;
  try { fs.unlinkSync(link); } catch (e) {
    try { fs.rmdirSync(link); } catch (e2) { /* 目录非空/已删都忽略 */ }
  }
}

// 用文件描述符接 stdout/stderr（proc.runToFiles：避开本机 pipe EPERM）。
const runToFiles = proc.runToFiles;

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function decodeAudio(payload = {}) {
  if (payload && Buffer.isBuffer(payload.buffer)) return payload.buffer;
  if (payload && typeof payload.base64 === 'string' && payload.base64.trim()) {
    // 允许带 data:audio/...;base64, 前缀
    const b64 = payload.base64.replace(/^data:[^;]+;base64,/, '');
    return Buffer.from(b64, 'base64');
  }
  return null;
}

function extOf(payload = {}) {
  const mime = String(payload.mime || payload.mimeType || '').toLowerCase();
  if (MIME_EXT[mime]) return MIME_EXT[mime];
  const name = String(payload.fileName || payload.filePath || '');
  const m = name.match(/\.(webm|ogg|wav|mp3|m4a|flac)$/i);
  return m ? m[1].toLowerCase() : 'webm';
}

/**
 * 把音频转写成文字。
 * @param {object} payload { base64?, buffer?, filePath?, mime?, timeoutMs? }
 * @returns {Promise<{ok:true,text:string,lang:string|null,ms:number}|{ok:false,code:string,error:string}>}
 */
async function transcribe(payload = {}) {
  const st = status();
  if (!st.available) return fail('ASR_UNAVAILABLE', st.reason || '离线语音不可用');

  let inputBuffer = decodeAudio(payload);
  let willCopyFile = null;
  if (!inputBuffer) {
    if (payload.filePath && fs.existsSync(payload.filePath)) willCopyFile = payload.filePath;
    else return fail('ASR_NO_AUDIO', '没有收到音频数据（需要 base64 / buffer / filePath 之一）');
  }
  if (inputBuffer && inputBuffer.length > MAX_BYTES) {
    return fail('ASR_TOO_LARGE', `音频超过 ${(MAX_BYTES / 1024 / 1024).toFixed(0)}MB 上限`);
  }
  if (inputBuffer && inputBuffer.length < 512) {
    return fail('ASR_TOO_SHORT', '音频太短（少于 0.1 秒），再按一次试试');
  }

  const t0 = Date.now();
  const workTag = stamp();
  let asrLink = null;
  let dataLink = null;
  let workReal = null;
  try {
    fs.mkdirSync(DATA_TMP, { recursive: true });
    // 数据目录也走 ASCII junction，避免 ffmpeg/sherpa 遇到中文路径
    dataLink = makeAsciiJunction(DATA_TMP, 'data');
    const workAscii = path.join(dataLink, `job-${workTag}`);
    fs.mkdirSync(workAscii, { recursive: true });
    workReal = path.join(DATA_TMP, `job-${workTag}`);
    fs.mkdirSync(workReal, { recursive: true });

    const ext = willCopyFile ? path.extname(willCopyFile).replace(/^\./, '') || extOf(payload) : extOf(payload);
    const inAscii = path.join(workAscii, `in.${ext}`);
    if (willCopyFile) {
      fs.copyFileSync(willCopyFile, inAscii);
    } else {
      fs.writeFileSync(inAscii, inputBuffer);
    }
    const bytes = fs.statSync(inAscii).size;
    if (bytes > MAX_BYTES) return fail('ASR_TOO_LARGE', `音频超过 ${(MAX_BYTES / 1024 / 1024).toFixed(0)}MB 上限`);

    // 1) 探时长（上限 60 秒；超限明确拒绝，不截断后假装识别完整）
    const probe = runToFiles(ffprobePath(), [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', inAscii
    ], { timeoutMs: 30000 });
    const dur = parseFloat((probe.stdout || '').trim());
    if (!Number.isFinite(dur) || dur <= 0) {
      return fail('ASR_BAD_AUDIO', '读不出音频时长（文件可能损坏或不是音频）',
        { detail: (probe.stderr || '').split(/\r?\n/).filter(Boolean).slice(-2).join(' ') });
    }
    if (dur > MAX_SECONDS + 0.5) {
      return fail('ASR_TOO_LONG', `语音时长为 ${dur.toFixed(1)} 秒，超过 ${MAX_SECONDS} 秒上限；请分段说。`);
    }

    // 2) 热进程优先（模型常驻）：转 float32 → websocket；任何失败都回退 CLI
    if (WARM_ENABLED && !WARM.dead) {
      try {
        const f32Ascii = path.join(workAscii, 'audio.f32');
        const convWarm = runToFiles(ffmpegPath(), [
          '-hide_banner', '-loglevel', 'error', '-y', '-i', inAscii,
          '-ar', '16000', '-ac', '1', '-f', 'f32le', '-acodec', 'pcm_f32le', f32Ascii
        ], { timeoutMs: 60000 });
        if (convWarm.status === 0 && fs.existsSync(f32Ascii) && fs.statSync(f32Ascii).size >= 4096) {
          const j = await warmAsk(fs.readFileSync(f32Ascii));
          const wt = String(j.text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_CHARS);
          return {
            ok: true,
            text: wt,
            empty: wt.length === 0,
            lang: typeof j.lang === 'string' ? j.lang.replace(/[<>|]/g, '') : null,
            emotion: typeof j.emotion === 'string' ? j.emotion.replace(/[<>|]/g, '') : null,
            durationSec: Math.round(dur * 1000) / 1000,
            ms: Date.now() - t0,
            version: ASR_VERSION,
            offline: true,
            mode: 'warm'
          };
        }
      } catch (e) {
        WARM.dead = true;
        cleanupWarm();
        console.warn('[asr] 热进程不可用，回退 CLI:', e.message);
      }
    }

    // 3) 统一转成 16kHz 单声道 wav
    const wavAscii = path.join(workAscii, 'audio.wav');
    const conv = runToFiles(ffmpegPath(), [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', inAscii,
      '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavAscii
    ], { timeoutMs: 60000 });
    if (conv.status !== 0 || !fs.existsSync(wavAscii) || fs.statSync(wavAscii).size < 1024) {
      return fail('ASR_BAD_AUDIO', '音频转码失败（格式不支持或文件损坏）',
        { detail: (conv.stderr || '').split(/\r?\n/).filter(Boolean).slice(-2).join(' ') });
    }

    // 3) sherpa 识别（工具目录也走 junction；CLI 不认中文路径）
    asrLink = makeAsciiJunction(TOOLS_DIR, 'tool');
    const exeAscii = path.join(asrLink, PLATFORM_DIR, PLATFORM_PKG, 'bin', EXE_NAME);
    const modelAscii = path.join(asrLink, 'model-sensevoice-int8', 'model.int8.onnx');
    const tokensAscii = path.join(asrLink, 'model-sensevoice-int8', 'tokens.txt');
    const r = runToFiles(exeAscii, [
      '--tokens=' + tokensAscii,
      '--sense-voice-model=' + modelAscii,
      '--sense-voice-use-itn=1',
      '--num-threads=1',
      wavAscii
    ], { cwd: path.dirname(exeAscii), timeoutMs: Number(payload.timeoutMs) || 120000 });

    if (r.error === 'EPERM') return fail('ASR_SPAWN_DENIED', '本机不允许启动子进程（EPERM），请改用打字输入');
    if (r.status !== 0) {
      return fail('ASR_FAILED', '离线识别进程失败',
        { detail: (r.stderr || '').split(/\r?\n/).filter(Boolean).slice(-3).join(' ') });
    }

    // 输出是一行 JSON（SenseVoice）；取最后一行能解析的对象。
    let parsed = null;
    for (const line of String(r.stdout || '').split(/\r?\n/).reverse()) {
      const s = line.trim();
      if (!s.startsWith('{')) continue;
      try { parsed = JSON.parse(s); break; } catch (e) { /* 下一行 */ }
    }
    if (!parsed || typeof parsed.text !== 'string') {
      return fail('ASR_BAD_OUTPUT', '识别结果不是预期格式',
        { detail: String(r.stdout || '').slice(0, 200) });
    }
    const text = String(parsed.text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_CHARS);
    return {
      ok: true,
      text,
      empty: text.length === 0,
      lang: typeof parsed.lang === 'string' ? parsed.lang.replace(/[<>|]/g, '') : null,
      emotion: typeof parsed.emotion === 'string' ? parsed.emotion.replace(/[<>|]/g, '') : null,
      durationSec: Math.round(dur * 1000) / 1000,
      ms: Date.now() - t0,
      version: ASR_VERSION,
      offline: true,
      mode: 'cli'
    };
  } catch (e) {
    return fail('ASR_ERROR', '语音识别异常：' + (e && e.message ? e.message : String(e)));
  } finally {
    try { if (workReal) fs.rmSync(workReal, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    if (asrLink) safeRemove(asrLink);
    if (dataLink) safeRemove(dataLink);
  }
}

module.exports = {
  ASR_VERSION,
  MAX_BYTES,
  MAX_SECONDS,
  TOOLS_DIR,
  EXE,
  MODEL,
  status,
  transcribe,
  _runToFiles: runToFiles
};
