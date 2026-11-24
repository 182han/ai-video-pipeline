// ============================================================
// 批量修 faststart（2026-11-24）
// ------------------------------------------------------------
// 为什么需要：
//   默认 ffmpeg 把 moov（元数据）写在文件尾。浏览器要读到尾部才知道时长/尺寸；
//   一旦服务端不支持 Range（反代吞掉 Range 就会这样），播放器只能整条下载完才出第一帧。
//   线上剪辑台「28 秒成片黑屏、时好时坏」就是这个组合。
//   出片口已改成 -movflags +faststart（src/videoProcessor.js），本脚本负责**存量**。
//
// 做什么：
//   扫描指定目录的 .mp4，逐个读顶层 box 顺序；moov 在 mdat 之后的，用
//   `ffmpeg -c copy -movflags +faststart` remux（不重编码、画质不变、秒级）。
//
// 安全：
//   默认 **dry-run**，只报告不改文件；加 --apply 才动手。
//   动手时先把原文件改名成 *.pre-faststart.bak 再换上新文件（--no-backup 可关掉）。
//   替换前会校验：新文件 moov 在 mdat 之前、大小与原件相差 ≤1%（否则放弃并保留原件）。
//
// 用法：
//   node scripts/fix-faststart.js                 # 只报告 output/
//   node scripts/fix-faststart.js --dir clips     # 只报告 clips/
//   node scripts/fix-faststart.js --apply         # 真改 output/
//   node scripts/fix-faststart.js --apply --dir clips --no-backup
// ============================================================
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const config = require('../config');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const NO_BACKUP = args.includes('--no-backup');
const dirArg = (() => {
  const i = args.indexOf('--dir');
  return i >= 0 ? args[i + 1] : 'output';
})();

const FFMPEG = config.FFMPEG_PATH;
const ROOT = path.join(__dirname, '..');
const TARGET = path.resolve(ROOT, dirArg);

function walkBoxes(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.statSync(file).size;
    const buf = Buffer.alloc(16);
    const boxes = [];
    let off = 0;
    while (off + 8 <= size && boxes.length < 64) {
      const n = fs.readSync(fd, buf, 0, 16, off);
      if (n < 8) break;
      let boxSize = buf.readUInt32BE(0);
      const type = buf.toString('latin1', 4, 8);
      if (boxSize === 1) {
        if (n < 16) break;
        boxSize = Number(buf.readBigUInt64BE(8));
      } else if (boxSize === 0) {
        boxSize = size - off;
      }
      boxes.push({ type, off, size: boxSize });
      if (boxSize <= 0) break;
      off += boxSize;
    }
    const moov = boxes.find((b) => b.type === 'moov');
    const mdat = boxes.find((b) => b.type === 'mdat');
    return {
      size,
      order: boxes.map((b) => b.type).join(' > '),
      moovOff: moov ? moov.off : -1,
      mdatOff: mdat ? mdat.off : -1,
      // moov 在 mdat 之前 = 读开头就能起播
      faststart: !!moov && (!mdat || moov.off < mdat.off)
    };
  } finally {
    fs.closeSync(fd);
  }
}

function remux(src, dst) {
  try {
    execFileSync(FFMPEG, [
      '-y', '-v', 'error', '-i', src,
      '-c', 'copy', '-movflags', '+faststart',
      dst
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    return { ok: true };
  } catch (e) {
    const msg = (e && e.stderr ? String(e.stderr).trim() : '') || (e && e.message) || 'ffmpeg 失败';
    return { ok: false, error: msg.split('\n').slice(-3).join(' | ') };
  }
}

function backupPath(file) {
  const base = file + '.pre-faststart.bak';
  if (!fs.existsSync(base)) return base;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return file + '.pre-faststart.' + stamp + '.bak';
}

function main() {
  if (!FFMPEG) {
    console.error('找不到 ffmpeg（config.FFMPEG_PATH 为空）。先修 ffmpeg 解析再跑本脚本。');
    process.exit(2);
  }
  if (!fs.existsSync(TARGET) || !fs.statSync(TARGET).isDirectory()) {
    console.error('目录不存在：' + TARGET);
    process.exit(2);
  }
  const files = fs.readdirSync(TARGET).filter((f) => f.toLowerCase().endsWith('.mp4')).sort();
  const rows = [];
  for (const f of files) {
    const full = path.join(TARGET, f);
    try {
      const info = walkBoxes(full);
      rows.push({ file: f, full, ...info });
    } catch (e) {
      rows.push({ file: f, full, error: e.message });
    }
  }

  console.log('目录：' + TARGET);
  console.log('模式：' + (APPLY ? 'APPLY（会改文件）' : 'DRY-RUN（只报告，不改文件）'));
  console.log('ffmpeg：' + FFMPEG);
  console.log('');
  console.log('文件'.padEnd(52) + '大小(MB)'.padStart(10) + '  box 顺序');
  console.log('-'.repeat(110));

  let need = 0;
  let fixed = 0;
  let failed = 0;
  for (const r of rows) {
    if (r.error) { console.log(r.file.padEnd(52) + '        -  ' + '读取失败: ' + r.error); failed++; continue; }
    const tag = r.faststart ? 'ok  ' : 'NEED';
    if (!r.faststart) need++;
    console.log(r.file.padEnd(52) + (r.size / 1048576).toFixed(1).padStart(10) + '  ' + tag + '  ' + r.order);
  }

  console.log('-'.repeat(110));
  console.log(`合计 ${rows.length} 条；需要修 ${need} 条；本来就好 ${rows.length - need - failed} 条；读取失败 ${failed} 条`);

  if (!APPLY) {
    if (need) console.log('\n这是 dry-run。确认无误后加 --apply 真正修复（会先备份原文件）。');
    process.exit(0);
  }

  console.log('\n开始 remux（-c copy，不重编码）…');
  const t0 = Date.now();
  for (const r of rows) {
    if (r.error || r.faststart) continue;
    const tmp = r.full + '.faststart.tmp.mp4';
    const t1 = Date.now();
    const run = remux(r.full, tmp);
    if (!run.ok) {
      failed++;
      console.log(`  FAIL ${r.file}：${run.error}`);
      try { fs.rmSync(tmp, { force: true }); } catch (e) { /* ignore */ }
      continue;
    }
    let after;
    try { after = walkBoxes(tmp); } catch (e) { after = null; }
    const sizeOk = after && Math.abs(after.size - r.size) <= Math.max(65536, r.size * 0.01);
    if (!after || !after.faststart || !sizeOk) {
      failed++;
      console.log(`  FAIL ${r.file}：remux 结果未通过校验（faststart=${after ? after.faststart : '?'}，大小差=${after ? after.size - r.size : '?'}）`);
      try { fs.rmSync(tmp, { force: true }); } catch (e) { /* ignore */ }
      continue;
    }
    try {
      if (!NO_BACKUP) fs.renameSync(r.full, backupPath(r.full));
      else fs.rmSync(r.full, { force: true });
      fs.renameSync(tmp, r.full);
      fixed++;
      console.log(`  OK   ${r.file}  ${((Date.now() - t1) / 1000).toFixed(2)}s  → ${after.order}`);
    } catch (e) {
      failed++;
      console.log(`  FAIL ${r.file}：替换失败 ${e.message}（临时文件保留：${path.basename(tmp)}）`);
    }
  }
  console.log(`\n完成：修复 ${fixed} 条，失败 ${failed} 条，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  process.exit(failed ? 1 : 0);
}

main();
