#!/usr/bin/env node
// ============================================================
// ASR 平台分支验收（2026-12-12）
// ------------------------------------------------------------
// 背景：线上容器里语音识别长期 available:false，根因是代码只写死 Windows 路径、
//       .dockerignore 又排除了整个 tools/asr。修好之后必须能在**没有 Linux 机器**
//       的情况下断言 Linux 分支：靠 asr.js 的 ASR_PLATFORM 测试钩子。
//
// 断言（纯本地、不起服务、不花钱）：
//   A1 默认平台 = process.platform（生产行为不被测试钩子改变）
//   A2 强制 linux：platform=linux、期望路径正确、available 与“该路径是否真的存在”一致、
//      绝不回退到 sherpa-win；缺二进制时 reason 里带出期望路径
//   A3 强制 linux 且不可用时：transcribe 必须返回 ASR_UNAVAILABLE（不能假装成功）
//   A4 强制 win：platform=win32，available 与本机 Windows 包是否存在一致
//   A5 ASR_DIR 指向空目录：available:false（负向：缺包必须报不可用）
// ============================================================

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = path.join(__dirname, '..');
const ASR_MOD = require.resolve('../src/assistant/asr');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-platform-'));

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✅ ${name}${extra ? `  —  ${extra}` : ''}`); }
  else { fail++; failures.push(name); console.log(`  ❌ ${name}${extra ? `  —  ${extra}` : ''}`); }
}

const savedEnv = {
  ASR_PLATFORM: process.env.ASR_PLATFORM,
  ASR_DIR: process.env.ASR_DIR,
  ASR_WARM: process.env.ASR_WARM
};

function loadAsr(patch = {}) {
  Object.keys(patch).forEach((k) => {
    if (patch[k] === undefined) delete process.env[k];
    else process.env[k] = patch[k];
  });
  delete require.cache[ASR_MOD];
  return require('../src/assistant/asr');
}

function toolsDir() {
  return process.env.ASR_DIR ? path.resolve(process.env.ASR_DIR) : path.join(APP, 'tools', 'asr');
}
function exeOf(platformDir, pkg, name) {
  return path.join(toolsDir(), platformDir, pkg, 'bin', name);
}

async function main() {
  console.log('='.repeat(64));
  console.log('ASR 平台分支验收（ASR_PLATFORM 测试钩子）');
  console.log('='.repeat(64));

  // A1 默认平台
  let asr = loadAsr({ ASR_PLATFORM: undefined, ASR_DIR: undefined });
  const s1 = asr.status();
  ok('A1 默认平台 = process.platform（生产行为不变）',
    s1.platform === process.platform, `platform=${s1.platform}`);

  // A2 强制 linux
  asr = loadAsr({ ASR_PLATFORM: 'linux' });
  const s2 = asr.status();
  const linuxExe = exeOf('sherpa-linux', 'sherpa-onnx-v2.0.1-linux-x64-static-no-tts', 'sherpa-onnx-offline');
  const linuxExists = fs.existsSync(linuxExe);
  ok('A2a 强制 linux：platform=linux，路径指向 sherpa-linux',
    s2.platform === 'linux' && s2.forcedPlatform === 'linux'
    && !String(s2.exe || '').includes('sherpa-win'));
  ok('A2b 强制 linux：available 与 Linux 二进制是否真实存在一致',
    s2.available === linuxExists, `exists=${linuxExists} available=${s2.available}`);
  ok('A2c 强制 linux 且缺包：reason 必须带出期望路径（可诊断）',
    linuxExists ? true : String(s2.reason || '').includes('sherpa-linux'),
    linuxExists ? '本机已有 Linux 包' : s2.reason);

  // A3 不可用时 transcribe 必须显式失败（用空 ASR_DIR 构造，任何机器都能测）
  const asrNoPkg = loadAsr({ ASR_PLATFORM: 'linux', ASR_DIR: TMP });
  const r = await asrNoPkg.transcribe({ filePath: path.join(TMP, 'nope.wav') });
  ok('A3 不可用时 transcribe → ASR_UNAVAILABLE（不假装成功）',
    r && r.ok === false && r.code === 'ASR_UNAVAILABLE', r && (r.code || r.error));

  // A4 强制 win（先清掉 A3 设的 ASR_DIR，否则测的是空目录）
  asr = loadAsr({ ASR_PLATFORM: 'win', ASR_DIR: undefined });
  const s4 = asr.status();
  const winExe = exeOf('sherpa-win', 'sherpa-onnx-v2.0.1-win-x64-shared-MD-Release-no-tts', 'sherpa-onnx-offline.exe');
  ok('A4 强制 win：platform=win32，available 与 Windows 包一致',
    s4.platform === 'win32' && s4.available === fs.existsSync(winExe),
    `exists=${fs.existsSync(winExe)} available=${s4.available}`);

  // A5 空目录负向
  asr = loadAsr({ ASR_PLATFORM: undefined, ASR_DIR: TMP });
  const s5 = asr.status();
  ok('A5 ASR_DIR 为空目录：available:false（缺包必须如实报不可用）',
    s5.available === false, s5.reason);

  // A6 / A7：热进程开关（2026-12-12）
  asr = loadAsr({ ASR_PLATFORM: undefined, ASR_DIR: undefined, ASR_WARM: '0' });
  ok('A6 ASR_WARM=0：强制关闭热进程', asr.status().warm.enabled === false);

  asr = loadAsr({ ASR_PLATFORM: undefined, ASR_DIR: undefined, ASR_WARM: undefined });
  const platformDir = process.platform === 'win32' ? 'sherpa-win' : 'sherpa-linux';
  const pkg = process.platform === 'win32'
    ? 'sherpa-onnx-v2.0.1-win-x64-shared-MD-Release-no-tts'
    : 'sherpa-onnx-v2.0.1-linux-x64-static-no-tts';
  const serverBin = path.join(APP, 'tools', 'asr', platformDir, pkg, 'bin',
    process.platform === 'win32' ? 'sherpa-onnx-offline-websocket-server.exe' : 'sherpa-onnx-offline-websocket-server');
  const expectedWarm = fs.existsSync(serverBin) && typeof globalThis.WebSocket === 'function';
  ok('A7 默认：仅当本机有 websocket server 且 Node 支持 WebSocket 才启用热进程',
    asr.status().warm.enabled === expectedWarm, `expected=${expectedWarm}`);

  // 还原环境，避免污染同进程后续使用
  Object.keys(savedEnv).forEach((k) => {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  });
  delete require.cache[ASR_MOD];

  console.log('\n' + '='.repeat(64));
  console.log(`结果: ${pass} 通过 / ${fail} 失败`);
  if (fail) {
    console.log('失败项: ' + failures.join(' | '));
    process.exit(1);
  }
  fs.rmSync(TMP, { recursive: true, force: true });
}

main().catch((e) => {
  console.error('ERR', e && e.message);
  process.exit(1);
});
