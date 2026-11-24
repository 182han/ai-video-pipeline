#!/usr/bin/env node
// ==========================================================
// 验收：ffmpeg / ffprobe 路径解析（零 spawn，可在禁止 spawn 的沙箱里跑）
// ==========================================================
// 背景（2026-11-24 线上事故）：
//   Docker 镜像里 ffmpeg 由 apt 装在 /usr/bin，内置 tools/ffmpeg 被 .dockerignore 排除，
//   Dockerfile 又写了 `ENV FFMPEG_PATH=`（空）。于是 config.FFMPEG_PATH 是空字符串：
//     · photoAdjust（手动调色）→ assertFfmpeg('') 直接抛「缺少 ffmpegPath」→ 调色 100% 失败
//     · autoGrade（出图自动调色）→ 拼出 "" -y ... → 报「ffmpeg 解码失败」
//   其它模块都写了 `config.FFMPEG_PATH || 'ffmpeg'`，所以只有这两个功能坏、视频流水线正常。
//
// 覆盖：
//   [1] 没有内置二进制时，config.FFMPEG_PATH 兜底成裸命令名 'ffmpeg'（不再是空串）
//   [2] 本机有内置二进制时，仍是绝对路径
//   [3] photoAdjust.resolveFfmpegPath：裸名按 PATH 解析、找不到返回 null、空值返回 null
//   [4] applyToPhoto 传裸名时不再被判成 E_FFMPEG_NOT_FOUND
//   [5] 契约不回退：空 ffmpegPath / 不存在的绝对路径仍然抛 E_FFMPEG_NOT_FOUND
//
// 运行：node scripts/verify-ffmpeg-resolution.js
// 说明：本套件不启动任何子进程，所以「ffmpeg 真的能跑」不在这里证明——那是
//       verify-photo-adjust.js 的职责（需要能 spawn 的环境）。
// ==========================================================
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const APP_DIR = path.join(__dirname, '..');
const CONFIG_PATH = path.join(APP_DIR, 'config');
const ADJUST_PATH = path.join(APP_DIR, 'src', 'processors', 'photoAdjust');

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}${detail ? `  —  ${detail}` : ''}`);
  } else {
    fail++;
    failures.push(name + (detail ? ` — ${detail}` : ''));
    console.log(`  ❌ ${name}${detail ? `  —  ${detail}` : ''}`);
  }
}

const realExists = fs.existsSync;
let hideCount = 0;

// 让 config 以为「没有内置二进制」：只拦 tools/ffmpeg 下的路径，其它照旧
function hideBundled(on) {
  if (on) {
    hideCount++;
    fs.existsSync = (p) => (/tools[\\/]ffmpeg/i.test(String(p)) ? false : realExists(p));
  } else {
    fs.existsSync = realExists;
  }
}

function freshConfig() {
  delete require.cache[require.resolve(CONFIG_PATH)];
  return require(CONFIG_PATH);
}

function main() {
  const photoAdjust = require(ADJUST_PATH);
  const oldFfmpegEnv = process.env.FFMPEG_PATH;
  const oldFfprobeEnv = process.env.FFPROBE_PATH;
  const oldPath = process.env.PATH;
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-ffmpeg-res-'));

  try {
    console.log('== 1. 没有内置二进制（= Docker 镜像）时不得得到空串 ==');
    // 显式清空，模拟「.env 留空 + 镜像里没有 tools/ffmpeg」
    process.env.FFMPEG_PATH = '';
    process.env.FFPROBE_PATH = '';
    let cfgNoBundle = null;
    try {
      hideBundled(true);
      cfgNoBundle = freshConfig();
    } finally {
      hideBundled(false);
    }
    ok('FFMPEG_PATH 兜底成裸命令名 ffmpeg', cfgNoBundle.FFMPEG_PATH === 'ffmpeg',
      JSON.stringify(cfgNoBundle.FFMPEG_PATH));
    ok('FFPROBE_PATH 兜底成裸命令名 ffprobe', cfgNoBundle.FFPROBE_PATH === 'ffprobe',
      JSON.stringify(cfgNoBundle.FFPROBE_PATH));

    console.log('== 2. 本机有内置二进制时仍是绝对路径（零回归） ==');
    const cfgBundled = freshConfig();
    ok('FFMPEG_PATH 是绝对路径且文件存在',
      path.isAbsolute(cfgBundled.FFMPEG_PATH) && realExists(cfgBundled.FFMPEG_PATH),
      cfgBundled.FFMPEG_PATH);
    ok('FFPROBE_PATH 是绝对路径且文件存在',
      path.isAbsolute(cfgBundled.FFPROBE_PATH) && realExists(cfgBundled.FFPROBE_PATH),
      cfgBundled.FFPROBE_PATH);

    console.log('== 3. resolveFfmpegPath：裸名按 PATH 解析（纯 fs，不执行） ==');
    const binDir = path.join(APP_DIR, 'tools', 'ffmpeg', 'bin');
    process.env.PATH = binDir + path.delimiter + (oldPath || '');
    const hit = photoAdjust.resolveFfmpegPath('ffmpeg');
    process.env.PATH = oldPath;
    ok('裸名 ffmpeg → PATH 上的真实文件', !!hit && path.isAbsolute(hit) && realExists(hit),
      hit || 'null');
    ok('PATH 上不存在的命令 → null',
      photoAdjust.resolveFfmpegPath('dsh-no-such-ffmpeg-xyz') === null);
    ok('空值 / undefined → null',
      photoAdjust.resolveFfmpegPath('') === null && photoAdjust.resolveFfmpegPath(undefined) === null);
    ok('绝对路径原样返回',
      photoAdjust.resolveFfmpegPath(cfgBundled.FFMPEG_PATH) === path.resolve(cfgBundled.FFMPEG_PATH));

    console.log('== 4. applyToPhoto 传裸名：不再被判成「缺少 ffmpegPath」 ==');
    const fakeImg = path.join(TMP, 'fake.png');
    fs.writeFileSync(fakeImg, Buffer.alloc(64, 1));
    let bareCode = null;
    let bareMsg = '';
    try {
      process.env.PATH = binDir + path.delimiter + (oldPath || '');
      photoAdjust.applyToPhoto({
        photo: { id: 'bare' }, params: { brightness: 10 },
        outDir: path.join(TMP, 'out-bare'), ffmpegPath: 'ffmpeg', originalPath: fakeImg
      });
      bareCode = 'OK';
    } catch (e) {
      bareCode = e && e.code;
      bareMsg = (e && e.message) || '';
    } finally {
      process.env.PATH = oldPath;
    }
    // 能 spawn 的环境：假 PNG 会被 ffmpeg 拒绝 → E_FFMPEG；
    // 禁止 spawn 的环境（本沙箱）：EPERM → 同样落 E_FFMPEG。两者都证明路径解析已通过。
    ok('裸名不再抛 E_FFMPEG_NOT_FOUND（路径解析已通过，后续交给 ffmpeg）',
      bareCode !== 'E_FFMPEG_NOT_FOUND', `code=${bareCode} ${String(bareMsg).slice(0, 60)}`);

    console.log('== 5. 契约不回退：空路径 / 不存在的路径仍然明确报错 ==');
    let emptyErr = null;
    try {
      photoAdjust.applyToPhoto({
        photo: { id: 'empty' }, params: { brightness: 10 },
        outDir: path.join(TMP, 'out-empty'), ffmpegPath: '', originalPath: fakeImg
      });
    } catch (e) { emptyErr = e; }
    ok('空 ffmpegPath → E_FFMPEG_NOT_FOUND（不静默放行）',
      !!emptyErr && emptyErr.code === 'E_FFMPEG_NOT_FOUND', emptyErr ? emptyErr.code : '未抛错');

    let missErr = null;
    try {
      photoAdjust.applyToPhoto({
        photo: { id: 'miss' }, params: { brightness: 10 },
        outDir: path.join(TMP, 'out-miss'),
        ffmpegPath: path.join(TMP, 'no-such-ffmpeg.exe'), originalPath: fakeImg
      });
    } catch (e) { missErr = e; }
    ok('不存在的绝对路径 → E_FFMPEG_NOT_FOUND',
      !!missErr && missErr.code === 'E_FFMPEG_NOT_FOUND', missErr ? missErr.code : '未抛错');
  } finally {
    process.env.FFMPEG_PATH = oldFfmpegEnv;
    process.env.FFPROBE_PATH = oldFfprobeEnv;
    process.env.PATH = oldPath;
    fs.existsSync = realExists;
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log('\n' + '='.repeat(64));
  console.log(`结果: ${pass} 通过 / ${fail} 失败`);
  if (fail) {
    console.log('失败项：');
    failures.forEach((f) => console.log(`  - ${f}`));
  }
  console.log('='.repeat(64));
  return fail ? 1 : 0;
}

let code = 1;
try {
  code = main();
} catch (e) {
  console.error('\n异常中断:', (e && e.stack) || e);
  code = 1;
}
process.exit(code);
