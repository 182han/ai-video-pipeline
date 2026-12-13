#!/usr/bin/env node
'use strict';

// 归档自检只读文档，不加载业务模块。--local-media 另行验证本地源文件。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const prefix = 'docs/spec/fengguang-2.0-';
const sources = [
  'docs/requirements/fengguang-2.0-product-spec-v1.md',
  'docs/milestones/fengguang-2.0-roadmap-v1.md',
  prefix + 'audit-v1.md',
  prefix + 'reproduction-v1.md',
  prefix + 'review-v1.md'
];
const handoff = prefix + 'handoff-v1.md';
const baseline = prefix + 'baseline-v1.json';
const samplePage = prefix + 'samples-v1.html';
const docs = [...sources, handoff, baseline, samplePage];
const sheets = Array.from({ length: 7 }, (_, i) => prefix + 'evidence-v1/samples-' + (i + 1) + '.jpg');
const local = process.argv.includes('--local-media');
const sha = input => crypto.createHash('sha256').update(input).digest('hex');
const sum = values => values.reduce((a, b) => a + b, 0);
const count = (rows, test) => rows.filter(test).length;
let passed = 0;
let failed = 0;
function check(name, condition) {
  if (condition) passed++;
  else failed++;
  console.log((condition ? '✓ ' : '✗ ') + name);
  return !!condition;
}

function verifyText(text) {
  // 不输出可疑内容。禁止本机路径、认证头、凭据字段值及整段图像数据。
  const privateText = /(?:[a-z]:[\\/]|file:\/\/|\/(?:home|Users)\/[^/\s]+\/|Bearer\s+\S+|sk-[\w-]{16,}|gh[pousr]_[\w-]{20,}|github_pat_\w+|glpat-[\w-]{12,}|https?:\/\/[^/\s]+@|data:image\/\w+;base64,|(?:api[_-]?key|password|access[_-]?key|secret|token)["']?\s*[:=]\s*["']?[\w.-]{6,})/i;
  check('8 份文档均无本机绝对路径或已知凭据模式', docs.every(file => !privateText.test(text[file])));
  const targets = new Set([...docs, ...sheets]);
  const links = [];
  for (const file of [...sources, handoff]) {
    for (const match of text[file].matchAll(/\]\(([^)]+)\)/g)) {
      const link = match[1].split('#')[0];
      if (link && !/^https?:\/\//.test(link)) {
        links.push(path.posix.join(path.posix.dirname(file), decodeURIComponent(link)));
      }
    }
  }
  check('Markdown 本地链接均指向归档内文件，共 ' + links.length + ' 处', links.length > 0 && links.every(link => targets.has(link)));

  const master = text[handoff];
  const table = master.slice(master.indexOf('\n## 14 '));
  const hashes = [...table.matchAll(/^\| (docs\/[^|]+?) \| ([a-f0-9]{64}) \|$/gm)];
  const recorded = new Map(hashes.map(([, file, hash]) => [file, hash]));
  check('5 份源文档全文 SHA-256 与交接表一致（LF）',
    hashes.length === 5 && sources.every(file => sha(text[file]) === recorded.get(file)));
  for (const [i, file] of sources.entries()) {
    const start = master.indexOf('\n## ' + (i + 9) + ' ');
    const end = master.indexOf('\n## ' + (i + 10) + ' ');
    const body = master.slice(master.indexOf('\n', start + 1), end).trim().replace(/\n---$/, '').trim();
    check('汇编正文与源文档一致 ' + file, start >= 0 && end > start
      && body === text[file].trim().replace(/^(#+) /gm, '##$1 '));
  }
}

function verifySheets(html) {
  const images = sheets.map(file => fs.readFileSync(path.join(root, file)));
  const bytes = sum(images.map(buf => buf.length));
  const dir = path.join(root, prefix + 'evidence-v1');
  check('7 张 JPEG 及 HTML 引用，合计 ' + bytes + ' B', fs.readdirSync(dir).length === 7
    && bytes === 2144755 && images.every((buf, i) => buf.readUInt16BE(0) === 0xffd8
      && html.includes('src="' + path.posix.relative('docs/spec', sheets[i]) + '"'))
    && sha(Buffer.concat(images)) === '912a090933c518c1bd2bde8f1cb9ba73b2baae720bcfb7f301181ce6d09c5735');
}

function verifySamples(html, clips) {
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  for (const [, code] of scripts) new vm.Script(code); // 仅编译语法，不执行页面代码
  check('样本页内嵌脚本语法', scripts.length > 0);
  const sampleJSON = html.match(/const\s+samples\s*=\s*(\[[^\n]*\]);/);
  const samples = sampleJSON ? JSON.parse(sampleJSON[1]) : [];
  const expected = clips.map(r => ({
    k: r.k, subject: r.effectiveSubject, card: r.cardId, scene: r.sceneKey,
    file: '../../' + r.file, photo: '../../' + r.photo.file,
    raw: r.photo.raw ? '../../' + r.photo.raw : null,
    measurement: r.measured, observation: r.visualObservation,
    prompt: r.prompt, imagePrompt: r.imagePrompt, qc: r.historicalQC
  }));
  check('HTML 的 42 条记录逐字段匹配基线', samples.length === 42
    && JSON.stringify(samples) === JSON.stringify(expected));
}

function verifyBaseline(data) {
  const { records, cards, finalDecode } = data;
  const clips = records.filter(r => r.cardId);
  const finals = records.filter(r => !r.cardId);
  check('42 片段、3 成片、39 张不同卡', data.schemaVersion === 'fengguang.phase1.audit.v1'
    && records.length === 45 && new Set(records.map(r => r.k)).size === 45
    && clips.length === 42 && new Set(clips.map(r => r.cardId)).size === 39
    && finals.length === 3 && finalDecode.length === 3
    && finals.every(r => finalDecode.some(f => f.k === r.k && f.status === 0 && !f.stderr)));
  const matches = clips.map(r => r.historicalQC?.contentMatch);
  check('历史内容匹配 35 通过、7 不符', matches.every(m => m && !m.skipped && m.frames === 3)
    && count(matches, m => m.passed === true) === 35 && count(matches, m => m.passed === false) === 7);
  const groups = ['biome', 'shot', 'motion', 'palette', 'lightDirection', 'foreground', 'scienceScale'];
  check('200 卡基线统计（180 正片、20 缓冲，中文 22、英文 16 条截短）',
    cards.features === 180 && cards.buffer === 20 && cards.chineseCoreTruncation === 22
    && cards.englishCoreTruncation === 16 && cards.genericChecks === 140 && cards.scaleAnchorNull === 162
    && cards.motion['静态'] === 165 && cards.palette['cold-minimal'] === 145 && cards.lightDirection.ambient === 169
    && groups.every(key => sum(Object.values(cards[key])) === 180));
  return clips;
}

function verifyManifest({ records, manifest }) {
  // 仅允许从本阶段的固定任务及片段序号推导出的精确清单读取本地文件。
  const tasks = { A: ['task_mwt21q0g_u3zo', 30], B: ['task_mwp70yzl_lh54', 9], C: ['task_mwnosz8o_uyl4', 3] };
  const expected = new Set(['assets/scene-cards/v3.3-final.json', 'data/skill-fengguang.rules.md']);
  const indexed = new Map(manifest.map(entry => [entry.path, entry]));
  const bound = records.every(r => {
    const [taskId, total] = tasks[r.k[0]] || [];
    const entry = indexed.get(r.file);
    if (!taskId || r.taskId !== taskId || !entry || r.measured.bytes !== entry.bytes
      || r.measured.hash !== entry.sha256.slice(0, 12)) return false;
    expected.add('data/tasks/' + taskId + '.json');
    if (!r.cardId) {
      expected.add('data/library/' + taskId + '_final.json');
      expected.add('output/' + taskId + '_final.mp4');
      return r.k === r.k[0] + 'F' && r.file === 'output/' + taskId + '_final.mp4';
    }
    const i = r.clipIndex;
    if (!Number.isInteger(i) || i < 0 || i >= total || r.k !== r.k[0] + (i + 1)) return false;
    const id = taskId + '_img_' + i;
    const video = 'clips/' + taskId + '_clip_' + (i + 1) + '.mp4';
    const image = 'clips/' + id + '.png';
    expected.add(video);
    expected.add(image);
    expected.add('data/photos/' + id + '.json');
    expected.add('data/library/' + taskId + '_c' + (i + 1) + '.json');
    if (r.photo.raw) expected.add('clips/' + id + '_graded.png');
    return r.file === video && r.photo.id === id
      && (r.photo.raw ? r.photo.raw === image && r.photo.grade.originalPath === image
        && r.photo.file === 'clips/' + id + '_graded.png' : r.photo.file === image);
  });
  return check('209 条清单路径与样本、大小、时间及哈希格式匹配', bound
    && manifest.length === 209 && indexed.size === 209 && expected.size === 209
    && manifest.every(e => expected.has(e.path) && Number.isSafeInteger(e.bytes) && e.bytes > 0
      && /^[a-f0-9]{64}$/.test(e.sha256) && new Date(e.mtime).toISOString() === e.mtime));
}

function verifyLocal(manifest) {
  const unavailable = [];
  const changed = [];
  for (const e of manifest) {
    const file = path.join(root, e.path);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || fs.realpathSync(file) !== file) unavailable.push(e.path);
      else if (stat.size !== e.bytes || stat.mtime.toISOString() !== e.mtime
        || sha(fs.readFileSync(file)) !== e.sha256) changed.push(e.path);
    } catch {
      unavailable.push(e.path);
    }
  }
  if (unavailable.length) console.log('未验证，文件缺失、不可读或非常规文件 ' + unavailable.length + ' 项');
  if (changed.length) console.log('源文件已变化 ' + changed.join(', '));
  check('本机 209 份源文件 SHA-256、大小、mtime 逐条一致', !unavailable.length && !changed.length);
}

function audit() {
  const missing = [...docs, ...sheets].filter(file => !fs.statSync(path.resolve(root, file), { throwIfNoEntry: false })?.isFile());
  if (!check('8 份文档、7 张抽帧表齐全', missing.length === 0)) {
    console.log('缺失 ' + missing.length + ' 项\n' + missing.join('\n'));
    return;
  }
  // 兼容 Git 在不同平台检出工作树时的 CRLF 转换。
  const text = Object.fromEntries(docs.map(file => [file, fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n')]));
  verifyText(text);
  verifySheets(text[samplePage]);
  const data = JSON.parse(text[baseline]);
  const clips = verifyBaseline(data);
  verifySamples(text[samplePage], clips);
  const valid = verifyManifest(data);
  if (local && valid && !failed) verifyLocal(data.manifest);
  else console.log('本机 209 份源文件未验证，归档不包含原片。完整归档可加 --local-media 另验。');
}

try {
  audit();
} catch (error) {
  check('归档解析异常 ' + error.name, false);
}
console.log('结果: ' + passed + ' 通过 / ' + failed + ' 失败');
if (failed) process.exitCode = 1;
