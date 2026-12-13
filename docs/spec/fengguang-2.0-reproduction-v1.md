# Fengguang 2.0 第一阶段复核方法

所有命令从 app 仓库根目录运行，只读现有文件，不启动服务、不调用模型、不连接数据库。ffmpeg/ffprobe路径读取项目配置。下列过程不使用有副作用的任务模块、测试套件或卡分配函数。运行可能耗时数分钟。

## 基线和文件归属

```powershell
git --no-optional-locks status --short --branch
git rev-parse HEAD
git remote
git for-each-ref '--format=%(refname:short) %(objectname)' refs/remotes/company/main refs/remotes/origin/main
```

本轮基线HEAD为 `b60099d77e3fb79aa27e281073476fce06725247`。本地远端引用不代表已联网验证远端实时状态。不要输出 `.env`、凭据文件或数据库连接串。

## 重测媒体

本轮42段首先以完整视频轨解码并选取每15帧的160×90灰度帧，各20帧。音频以完整流volumedetect测量，3成片另用 `-xerror -f null -` 完整解码，均exit 0且无error输出。JSON保留各段的时长、尺寸、帧率、流、大小、音频电平与描述性像素差。

以下命令按照证据JSON中的路径重测。默认测全部45条，输出至终端。检测到源文件哈希变化就停止，避免把新文件误作旧基线。配置读取和媒体读取不产生新视频或图片。

```powershell
@'
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const root = process.cwd();
const config = require(path.join(root, 'config'));
const data = JSON.parse(fs.readFileSync(path.join(root, 'docs/spec/fengguang-2.0-baseline-v1.json'), 'utf8'));
function run(bin, args) {
  const r = spawnSync(bin, args, { maxBuffer: 16 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error(r.error?.message || r.stderr.toString());
  return r;
}
function file(p) { return path.resolve(root, p); }
function check(p) {
  const expected = data.manifest.find(x => x.path === p);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file(p))).digest('hex');
  if (!expected || sha !== expected.sha256) throw new Error('基线文件变化 ' + p);
}
function diff(a, b) {
  if (a.length !== 14400 || b.length !== 14400) throw new Error('灰度帧大小异常');
  let total = 0;
  for (let i = 0; i < a.length; i++) total += Math.abs(a[i] - b[i]);
  return total / a.length;
}
function gray(p) {
  return run(config.FFMPEG_PATH, ['-v','error','-threads','2','-i',file(p),'-vf','scale=160:90:flags=area,format=gray','-frames:v','1','-f','rawvideo','pipe:1']).stdout;
}
for (const x of data.records) {
  check(x.file);
  const probe = JSON.parse(run(config.FFPROBE_PATH, ['-v','error','-show_entries','format=duration,size,bit_rate:stream=index,codec_type,codec_name,width,height,r_frame_rate,duration','-of','json',file(x.file)]).stdout);
  const hasAudio = probe.streams.some(s => s.codec_type === 'audio');
  const audioText = hasAudio ? run(config.FFMPEG_PATH, ['-nostdin','-hide_banner','-nostats','-v','info','-i',file(x.file),'-map','0:a:0','-af','volumedetect','-f','null','-']).stderr.toString() : '';
  const result = {
    sample:x.k, probe,
    mean:audioText.match(/mean_volume: ([^ ]+)/)?.[1] ?? null,
    peak:audioText.match(/max_volume: ([^ ]+)/)?.[1] ?? null
  };
  if (x.photo) {
    check(x.photo.file);
    const raw = run(config.FFMPEG_PATH, ['-nostdin','-v','error','-xerror','-threads','3','-i',file(x.file),'-an','-vf','select=not(mod(n\\,15)),scale=160:90:flags=area,format=gray','-fps_mode','passthrough','-f','rawvideo','pipe:1']).stdout;
    if (!raw.length || raw.length % 14400) throw new Error('抽帧失败 ' + x.k);
    const frames = Array.from({length:raw.length / 14400}, (_,i) => raw.subarray(i*14400, (i+1)*14400));
    const ds = frames.slice(1).map((f,i) => diff(frames[i],f));
    result.n = frames.length;
    result.first = diff(gray(x.photo.file), frames[0]);
    result.dm = ds.reduce((a,b) => a+b,0) / ds.length;
    result.max = Math.max(...ds);
    result.end = diff(frames[0], frames.at(-1));
    if (x.photo.raw) { check(x.photo.raw); result.before = diff(gray(x.photo.raw), frames[0]); }
  } else {
    const decoded = run(config.FFMPEG_PATH, ['-nostdin','-v','error','-xerror','-threads','3','-i',file(x.file),'-f','null','-']);
    result.decodeExit = decoded.status;
    result.decodeError = decoded.stderr.toString();
  }
  console.log(JSON.stringify(result));
}
'@ | node -
```

原始结果的 `first/before/dm/max/end` 保留三位小数，复测显示更多小数属于精度差异。`end` 对应0秒和9.5秒抽样帧，不能写成实际容器最后一帧。抽帧及灰度缩放抹去了大量细节，不能根据MAD设定真假阈值。这里的完整解码成功只证明该解码命令处理了媒体流，不证明内容真实性和TV兼容性。

## 复核保护清单

以下检查209个源文件的SHA-256、大小、mtime。它检验的是记录快照之后的变化。

```powershell
@'
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const d=JSON.parse(fs.readFileSync('docs/spec/fengguang-2.0-baseline-v1.json','utf8'));
let changed=[];
for(const e of d.manifest){
  const p=path.resolve(e.path);
  if(!fs.existsSync(p)){ changed.push({path:e.path,reason:'missing'});continue; }
  const s=fs.statSync(p);
  const h=crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  if(h!==e.sha256||s.size!==e.bytes||s.mtime.toISOString()!==e.mtime) changed.push({path:e.path,reason:'hash/size/mtime'});
}
console.log(JSON.stringify({checked:d.manifest.length,changed}));
if(changed.length)process.exitCode=1;
'@ | node -
```

本轮生成样本浏览页使用单独的报告缩略图，每图六行、四列，列为源图/0秒/4.5秒/9.5秒，256×144每格，2像素白色间隔。缩略图是文档插图，文件位于 `docs/spec/fengguang-2.0-evidence-v1/`。原片和原图未复制覆盖，图像提取与拼图通过内存管道完成。

## 运行态及后续测试

本轮没有运行完整回归、厂商请求、生产数据库或UI主流程。后续代码变更依契约先有旧实现失败的负向用例，再验证新实现。执行门禁前要检查哪些脚本会启动实例、计费或写数据，以当前3001单实例与授权范围为边界安排。

第一阶段不以修复测试、重跑真实生成或修改历史QC作为收尾条件。审计中的“不通过”和“未验证”作为后续阶段输入，不能悄悄写回为通过。
