#!/usr/bin/env node
// ============================================================
// 主题颜色守卫（2026-12-08 新增）
// ------------------------------------------------------------
// 事故：小智「历史对话」抽屉第一版把颜色写死成深色（深绿底 + color:inherit），
// 夜间正常、切到日间（html[data-theme=light]）按钮和抽屉直接“消失”。
// 根因不是不知道主题机制，而是**内联样式绕过了主题类/变量**且没有门禁拦截。
//
// 规则（与 app/AGENTS.md 红线 29 对应）：
//   1. 前端组件的颜色一律用主题类（bg-s1 / text-ink / border-white/* / bg-accent/*）
//      或 CSS 变量（var(--ink) / rgb(var(--ink-rgb) / .1)）；
//   2. 内联 style 里**不允许**出现主题色字面量（hex/rgb/hsl）；
//   3. 确实必须写死的（媒体底 #000、遮罩 rgba(0,0,0,α)、色带调色板等），
//      必须在同一行标 `theme-exempt: 理由`，否则本脚本判失败。
//
// 为什么这样拦得住：门禁只认脚本结果，不依赖任何 Agent 记得读文档。
// ============================================================

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'web', 'src');

// 主题色属性（只查这些；布局/尺寸不在范围内）
const COLOR_PROPS = /(?:^|[,{\s(])(background|backgroundColor|color|borderColor|borderTopColor|borderBottomColor|borderLeftColor|borderRightColor|outlineColor|fill|stroke)\s*:\s*(['"])(.*?)\2/g;

// 允许的“主题无关”值
const ALLOW = [
  /^transparent$/i,
  /^inherit$/i,
  /^currentcolor$/i,
  /^none$/i,
  /^var\(--/,                    // CSS 变量
  /^rgb\(var\(--/,               // Tailwind 通道写法
  /^rgba\(var\(--/,
  /^calc\(/,
  /^#(?:000|000000|fff|ffffff)$/i,                       // 纯黑白（媒体底 / 反色小标签）
  /^rgba?\(\s*0\s*,\s*0\s*,\s*0\s*(?:,|\))/i,            // 纯黑遮罩
  /^rgba?\(\s*4\s*,\s*7\s*,\s*5\s*(?:,|\))/i             // 页面既有深遮罩
];

// 行内豁免标记
const EXEMPT = /theme-exempt\s*:/;
// 整文件豁免（只给“数据颜色”用，例如调色板；组件文件禁止用）
const FILE_EXEMPT = /theme-exempt-file\s*:/;
// 词条文件是文案数据，不是样式（「color: 色彩」这种会被误判）
const SKIP_DIR = path.join('i18n', 'messages');

function listFiles(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) out.push(...listFiles(full));
    else if (/\.js$/i.test(name)) out.push(full);
  }
  return out;
}

function scanText(text, fileLabel) {
  const hits = [];
  const lines = String(text).split(/\r?\n/);
  if (lines.some((l) => FILE_EXEMPT.test(l))) return hits;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (EXEMPT.test(line)) continue;
    COLOR_PROPS.lastIndex = 0;
    let m;
    while ((m = COLOR_PROPS.exec(line)) !== null) {
      const prop = m[1];
      const value = String(m[3] || '').trim();
      if (!value) continue;
      if (ALLOW.some((re) => re.test(value))) continue;
      hits.push({ file: fileLabel, line: i + 1, prop, value });
    }
  }
  return hits;
}

function main() {
  const files = listFiles(SRC);
  const violations = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f);
    if (rel.split(path.sep).join('/').includes(SKIP_DIR.split(path.sep).join('/'))) continue;
    violations.push(...scanText(fs.readFileSync(f, 'utf8'), rel));
  }

  // 判据自检：坏样例必须报、好样例必须不报（防止正则写歪导致“永远绿”）
  const bad = scanText("const s = { color: '#123456', background: 'rgb(1,2,3)' };", '<selftest:bad>');
  const good = scanText("const s = { color: 'var(--ink)', background: 'rgb(var(--ink-rgb) / .06)' };", '<selftest:good>');
  const exempt = scanText("const s = { background: '#000' }; // theme-exempt: 媒体底", '<selftest:exempt>');
  const selfOk = bad.length === 2 && good.length === 0 && exempt.length === 0;

  console.log('=== 主题颜色守卫 ===');
  console.log(`扫描文件: ${files.length} 个（web/src/**/*.js）`);
  console.log(`自检: 坏样例命中 ${bad.length}/2，好样例命中 ${good.length}/0，豁免行命中 ${exempt.length}/0 → ${selfOk ? '通过' : '失败'}`);

  if (!selfOk) {
    console.log('\n结果: 0 通过 / 1 失败（自检失败，先修脚本）');
    process.exit(1);
  }

  if (violations.length) {
    console.log(`\n发现 ${violations.length} 处内联主题色字面量：`);
    for (const v of violations) {
      console.log(`  ✗ ${v.file}:${v.line}  ${v.prop}: ${v.value}`);
    }
    console.log('\n修法：改用主题类（bg-s1/text-ink/border-white/*/bg-accent/*）或 var(--ink)；');
    console.log('确需写死（媒体底、遮罩、色带调色板）时在同一行加 `theme-exempt: 理由`。');
    console.log(`\n结果: 0 通过 / ${violations.length} 失败`);
    process.exit(1);
  }

  console.log('\n✓ 未发现内联主题色字面量（全部走主题类/变量或已豁免）');
  console.log('结果: 1 通过 / 0 失败');
}

main();
