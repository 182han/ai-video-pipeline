#!/usr/bin/env node
// ============================================================
// 小智「历史对话」属性测试（2026-12-08）
// ------------------------------------------------------------
// 把本轮修过的每个 bug 变成一条**不变量**（property），用带种子的随机数据反复打：
//   P1 搜索必须覆盖全部正文（不只是第一句）
//   P2 结果必须解释命中（snippet 含查询、matchedIn 合法）
//   P3 「对话时间」= 最后一条消息时间；改名/置顶不得改变它
//   P4 索引缓存必须随文件更新失效（读到的不是旧数据）
//   P5 置顶会话必须排在未置顶之前
//   P6 软删除：文件进 trash、列表不再出现、会话读不到
//   P7 标题/首句命中必须排在正文命中之前
//   P8 非真实会话（非 s_ 前缀）不得出现在历史列表
//   P9 英文搜索大小写不敏感，且回显保留原文大小写
//   P10 列表操作是只读的：listSessions 不得改任何文件（mtime/size 不变）
//   P11 limit 生效且不越界
// 运行：node scripts/verify-assistant-history-properties.js
// 依赖：纯 fs + src/assistant/memory.js；不需要起服务、不花钱。
// ============================================================

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// 必须在使用 memory 之前指向隔离目录（memory.js 在 require 时解析 BASE_DIR）
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'xz-props-'));
process.env.ASSISTANT_DIR = path.join(TMP, 'assistant');
const memory = require('../src/assistant/memory');

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✅ ${name}${extra ? `  —  ${extra}` : ''}`); }
  else { fail++; failures.push(name); console.log(`  ❌ ${name}${extra ? `  —  ${extra}` : ''}`); }
}

// 固定种子 PRNG（mulberry32）：失败可复现，不依赖 Math.random 的全局状态。
function prng(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = prng(20261208);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const int = (min, max) => min + Math.floor(rand() * (max - min + 1));

const TMP_TOKEN = () => 'tk' + Math.floor(rand() * 1e9).toString(36) + '测';
const WORDS = ['极光', '雪山', '沙丘', '银河', '海岸', '森林', '瀑布', 'thunder', 'Aurora', 'mist'];

function ts(offsetMs) {
  return new Date(Date.now() - offsetMs).toISOString();
}

function makeSession(extra = {}) {
  const id = 's_prop' + Math.floor(rand() * 1e12).toString(36);
  const s = memory.getOrCreate(id);
  const msgs = extra.messages || [];
  msgs.forEach((m, i) => {
    memory.appendMessage(id, { role: m.role, text: m.text, at: m.at || ts((msgs.length - i) * 60000) });
  });
  if (extra.title) memory.setTitle(id, extra.title);
  if (extra.pinned) memory.setPinned(id, true);
  return { id, s };
}

function body(n = 3) {
  return Array.from({ length: n }, () => pick(WORDS)).join(' ');
}

// ---------- P1 / P2 / P9：搜索覆盖全文 + 命中解释 + 大小写 ----------
function p1SearchCoversAllMessages(iterations = 40) {
  let bad = 0;
  let sample = '';
  for (let i = 0; i < iterations; i += 1) {
    const token = TMP_TOKEN();
    const k = int(1, 6);
    const at = int(0, k - 1);               // token 出现在随机位置（包含第 2 条以后）
    const msgs = [];
    for (let j = 0; j < k; j += 1) {
      msgs.push({ role: j % 2 ? 'assistant' : 'user', text: body() + (j === at ? ' ' + token + ' ' : '') });
    }
    const { id } = makeSession({ messages: msgs });
    const res = memory.listSessions(500, { idPattern: /^s_/, query: token.toLowerCase() });
    const hit = res.find((r) => r.id === id);
    const control = makeSession({ messages: [{ role: 'user', text: '完全无关 ' + body() }] });
    const noHit = res.find((r) => r.id === control.id);
    const inSnippet = hit && String(hit.snippet || '').toLowerCase().includes(token.toLowerCase());
    const validField = hit && ['title', 'preview', 'content'].includes(hit.matchedIn);
    if (!hit || !inSnippet || !validField || noHit) {
      bad += 1;
      if (!sample) sample = `iter=${i} pos=${at}/${k} hit=${!!hit} snippet=${hit && hit.snippet} field=${hit && hit.matchedIn} falsePositive=${!!noHit}`;
    }
  }
  ok(`P1 搜索覆盖全部正文（随机 ${iterations} 次，token 放随机位置）`, bad === 0, bad ? sample : '');
  ok(`P2 结果必须解释命中（snippet 含查询 + matchedIn 合法，${iterations} 次）`, bad === 0, bad ? sample : '');
  ok('P8 非真实会话（非 s_ 前缀）不出现在列表',
    memory.listSessions(500, { idPattern: /^s_/ }).every((r) => /^s_/.test(r.id)));
}

// ---------- P9：大小写 ----------
function p9CaseInsensitive() {
  const token = 'Aurora' + Math.floor(rand() * 1e6);
  const { id } = makeSession({ messages: [{ role: 'user', text: '记录 ' + token }] });
  const res = memory.listSessions(500, { idPattern: /^s_/, query: token.toLowerCase() });
  const hit = res.find((r) => r.id === id);
  ok('P9 英文搜索大小写不敏感，且回显保留原文大小写',
    !!hit && String(hit.snippet || '').includes(token), hit && hit.snippet);
}

// ---------- P3：对话时间不被元数据污染 ----------
function p3MetadataDoesNotMoveTime(iterations = 30) {
  let bad = 0;
  let sample = '';
  for (let i = 0; i < iterations; i += 1) {
    const oldAt = ts((int(1, 30) * 24 * 60 + int(0, 59)) * 60000); // 1–30 天前
    const { id } = makeSession({ messages: [{ role: 'user', text: '旧对话 ' + body(), at: oldAt }] });
    const before = memory.listSessions(500, { idPattern: /^s_/ }).find((r) => r.id === id);
    memory.setTitle(id, '改名' + i);
    memory.setPinned(id, true);
    memory.setPinned(id, false);
    const after = memory.listSessions(500, { idPattern: /^s_/ }).find((r) => r.id === id);
    const okTime = before && after && before.lastActiveAt === after.lastActiveAt
      && after.lastActiveAt === oldAt;
    if (!okTime) {
      bad += 1;
      if (!sample) sample = `iter=${i} before=${before && before.lastActiveAt} after=${after && after.lastActiveAt} expect=${oldAt}`;
    }
  }
  ok(`P3 改名/置顶不改变对话时间（lastActiveAt，${iterations} 次）`, bad === 0, bad ? sample : '');
}

// ---------- P4：缓存随文件更新失效 ----------
function p4CacheInvalidates(iterations = 25) {
  let bad = 0;
  let sample = '';
  for (let i = 0; i < iterations; i += 1) {
    const { id } = makeSession({ messages: [{ role: 'user', text: '初始 ' + body() }] });
    const first = memory.listSessions(500, { idPattern: /^s_/ }).find((r) => r.id === id);
    const newAt = new Date().toISOString();
    memory.appendMessage(id, { role: 'assistant', text: '新增内容 ' + TMP_TOKEN(), at: newAt });
    const second = memory.listSessions(500, { idPattern: /^s_/ }).find((r) => r.id === id);
    if (!first || !second || second.messages !== first.messages + 1
      || second.lastActiveAt !== newAt) {
      bad += 1;
      if (!sample) sample = `iter=${i} msgs ${first && first.messages}→${second && second.messages} at=${second && second.lastActiveAt}`;
    }
  }
  ok(`P4 追加消息后索引缓存立即失效（${iterations} 次）`, bad === 0, bad ? sample : '');
}

// ---------- P5：置顶排序 ----------
function p5PinnedFirst(iterations = 20) {
  let bad = 0;
  let sample = '';
  for (let i = 0; i < iterations; i += 1) {
    const a = makeSession({ messages: [{ role: 'user', text: '较新 ' + body(), at: ts(1000) }] });
    const b = makeSession({ messages: [{ role: 'user', text: '较旧 ' + body(), at: ts(86400000 * 5) }] });
    memory.setPinned(b.id, true);   // 更旧的置顶
    const res = memory.listSessions(500, { idPattern: /^s_/ });
    const ib = res.findIndex((r) => r.id === b.id);
    const ia = res.findIndex((r) => r.id === a.id);
    const pinnedFirst = res.length > 1 && res[0].pinned === true;
    if (!(ib >= 0 && ia >= 0 && ib < ia && pinnedFirst)) {
      bad += 1;
      if (!sample) sample = `iter=${i} pinnedIdx=${ib} normalIdx=${ia} head=${res[0] && res[0].pinned}`;
    }
    memory.setPinned(b.id, false);
  }
  ok(`P5 置顶会话始终排在未置顶之前（${iterations} 次）`, bad === 0, bad ? sample : '');
}

// ---------- P6：软删除 ----------
function p6SoftDelete(iterations = 20) {
  let bad = 0;
  let sample = '';
  for (let i = 0; i < iterations; i += 1) {
    const { id } = makeSession({ messages: [{ role: 'user', text: '待删 ' + body() }] });
    const before = memory.getSession(id);
    const removed = memory.removeSession(id);
    const gone = memory.getSession(id) === null;
    const inTrash = fs.existsSync(path.join(process.env.ASSISTANT_DIR, 'trash', id + '.json'));
    const listed = memory.listSessions(500, { idPattern: /^s_/ }).some((r) => r.id === id);
    if (!before || !removed || !gone || !inTrash || listed) {
      bad += 1;
      if (!sample) sample = `iter=${i} removed=${removed} gone=${gone} trash=${inTrash} listed=${listed}`;
    }
  }
  ok(`P6 软删除：可恢复（进 trash）+ 列表消失 + 读不到（${iterations} 次）`, bad === 0, bad ? sample : '');
}

// ---------- P7：相关性排序 ----------
function p7Relevance(iterations = 15) {
  let bad = 0;
  let sample = '';
  for (let i = 0; i < iterations; i += 1) {
    const token = TMP_TOKEN();
    // 标题命中：token 只在标题里（正文不含）
    const titleHit = makeSession({ messages: [{ role: 'user', text: '普通 ' + body() }], title: '关于 ' + token });
    // 正文命中：token 只在正文里（标题/首句不含）
    const contentHit = makeSession({ messages: [{ role: 'user', text: '普通 开头 ' + body() }, { role: 'assistant', text: '中段 ' + token }] });
    const res = memory.listSessions(500, { idPattern: /^s_/, query: token.toLowerCase() });
    const t = res.find((r) => r.id === titleHit.id);
    const c = res.find((r) => r.id === contentHit.id);
    if (!t || !c || res.indexOf(t) > res.indexOf(c)) {
      bad += 1;
      if (!sample) sample = `iter=${i} titleField=${t && t.matchedIn} contentField=${c && c.matchedIn}`;
    }
    memory.setTitle(titleHit.id, '');
  }
  ok(`P7 标题/首句命中排在正文命中之前（${iterations} 次）`, bad === 0, bad ? sample : '');
}

// ---------- P10：只读性 ----------
function p10ReadOnly() {
  const dir = path.join(process.env.ASSISTANT_DIR, 'sessions');
  const before = fs.readdirSync(dir).sort().map((n) => {
    const st = fs.statSync(path.join(dir, n));
    return n + ':' + st.size + ':' + st.mtimeMs;
  });
  memory.listSessions(500, { idPattern: /^s_/, query: '测' });
  memory.listSessions(500, { idPattern: /^s_/ });
  const after = fs.readdirSync(dir).sort().map((n) => {
    const st = fs.statSync(path.join(dir, n));
    return n + ':' + st.size + ':' + st.mtimeMs;
  });
  ok('P10 listSessions 是只读的（文件数量/大小/mtime 均不变）',
    before.length === after.length && before.every((v, i) => v === after[i]));
}

// ---------- P11：limit ----------
function p11Limit() {
  const all = memory.listSessions(500, { idPattern: /^s_/ });
  const five = memory.listSessions(5, { idPattern: /^s_/ });
  const zero = memory.listSessions(0, { idPattern: /^s_/ });
  const huge = memory.listSessions(99999, { idPattern: /^s_/ });
  ok('P11 limit 语义（5 → min(5,总数)，0 → 0 条，超大 → 不超过扫描上限）',
    five.length === Math.min(5, all.length)
    && zero.length === 0
    && huge.length === Math.min(all.length, 500));
}

function main() {
  console.log('='.repeat(64));
  console.log('小智历史对话 · 属性测试（种子 20261208，隔离目录）');
  console.log('='.repeat(64));
  p1SearchCoversAllMessages();
  p9CaseInsensitive();
  p3MetadataDoesNotMoveTime();
  p4CacheInvalidates();
  p5PinnedFirst();
  p6SoftDelete();
  p7Relevance();
  p10ReadOnly();
  p11Limit();
  console.log('\n' + '='.repeat(64));
  console.log(`结果: ${pass} 通过 / ${fail} 失败`);
  if (fail) {
    console.log('失败项: ' + failures.join(' | '));
    process.exit(1);
  }
  fs.rmSync(TMP, { recursive: true, force: true });
}

main();
