# 本地语音识别（ASR）：sherpa-onnx + SenseVoice

> 用途：小智对话页的「按住说话 → 转文字」。**完全离线、零 API 费用**。
> 目录约 330 MB，已在 `.gitignore` 排除，换机器按本文恢复。

## 组件与校验

| 组件 | 版本/文件 | SHA256 |
|---|---|---|
| sherpa-onnx CLI（Windows x64） | `sherpa-win/…-win-x64-shared-MD-Release-no-tts/bin/sherpa-onnx-offline.exe` | 包 SHA256 `11fd6a50b97eed38b54fb16d8219f49b16aa7f6a8e43a042316469ef47652e82` |
| SenseVoice int8 模型 | `model-sensevoice-int8/model.int8.onnx`（239,233,841 字节） | `c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51` |
| 单文件包（可删） | `sherpa-onnx-non-streaming-asr-x64-v2.0.1.exe` | `e97000a7305aa305524a36ead628642aa5b2259e5e2c3559dfe8256f9398741c` |

官方校验值来源：<https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.1> 的 `checksum.txt`；
模型哈希来源：HuggingFace 仓库 `csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17` 的 LFS 元数据。

## 许可证

- sherpa-onnx：**Apache-2.0**（<https://github.com/k2-fsa/sherpa-onnx>）
- SenseVoiceSmall（ModelScope `iic/SenseVoiceSmall`）：**Apache-2.0**（模型包内 `LICENSE` 指向 FunASR 仓库）

## 恢复步骤

```powershell
# 1) 下载 Windows 包（本机直连 github.com 超时，用镜像；下载后必须核对上面的 SHA256）
node app\tools\asr\_fetch.js "https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.1/sherpa-onnx-v2.0.1-win-x64-shared-MD-Release-no-tts.tar.bz2" "app\tools\asr\sherpa-win-x64.tar.bz2"
tar -xjf app\tools\asr\sherpa-win-x64.tar.bz2 -C app\tools\asr\sherpa-win

# 2) 下载模型三个文件（model.int8.onnx / tokens.txt / LICENSE）到 model-sensevoice-int8\
#    推荐 hf-mirror：https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/<文件名>
```

## Linux / 容器（部署用，2026-12-12 补）

线上是 Linux 容器，**不能**用 Windows 那份包。规则：

1. 下载官方静态包（静态链接，容器里不需要 `LD_LIBRARY_PATH`）：
```
sherpa-onnx-v2.0.1-linux-x64-static-no-tts.tar.bz2
```
2. 解压到 `app/tools/asr/sherpa-linux/`，保证最终路径是：
```
app/tools/asr/sherpa-linux/sherpa-onnx-v2.0.1-linux-x64-static-no-tts/bin/sherpa-onnx-offline
```
3. 模型目录 `tools/asr/model-sensevoice-int8/` 与 Windows **共用**，不用再下一份。
4. `.dockerignore` 已经：排除 `sherpa-win`、`*.tar.bz2`、`*.exe`、`_fetch*.js`；
   放行 `sherpa-linux` 与模型（模型约 228MB + Linux 二进制约 35MB，镜像会变大，属预期）。
5. `Dockerfile` 里有 `chmod +x` 兜底（Windows 构建上下文可能丢执行位）。
6. 容器内自检（部署方执行）：
```bash
docker compose exec app sh -c \
  'ls -l tools/asr/sherpa-linux/*/bin/sherpa-onnx-offline && \
   node -e "console.log(JSON.stringify(require(\"./src/assistant/asr\").status(),null,2))"'
```
期望：权限 `-rwxr-xr-x`，`available: true`，`platform: "linux"`。

> 本机（Windows）没有 Linux 包，`available:false` 是**预期**；用
> `ASR_PLATFORM=linux node scripts/verify-asr-platform.js` 可以在 Windows 上断言该分支。

## 运行（重要：路径不能含中文）

CLI **不认非 ASCII 路径**（本仓库路径含“测试”，会报 `tokens does not exist`）。
生产接入时用 ASCII 的 junction 指向工具目录，再传 junction 路径：

```powershell
$link = Join-Path $env:TEMP "asrlink"
New-Item -ItemType Junction -Path $link -Target "app\tools\asr" -Force
& "$link\sherpa-win\...\bin\sherpa-onnx-offline.exe" `
  --tokens="$link\model-sensevoice-int8\tokens.txt" `
  --sense-voice-model="$link\model-sensevoice-int8\model.int8.onnx" `
  --sense-voice-use-itn=1 --num-threads=1 "$link\model-sensevoice-int8\test_wavs\zh.wav"
```

实测（2026-11-15）：中文样例输出 `开饭时间早上9点至下午5点。`，
`Elapsed 0.346s / 音频 5.592s`（RTF 0.062），进程总耗时 2.64s（含模型加载）。

## 性能：热进程（2026-12-12）

默认启用（包里有 `sherpa-onnx-offline-websocket-server` 时）：

| 场景 | 实测（Windows，9 秒英文样例） |
|---|---|
| 冷启动 CLI（每次加载模型） | 约 2.7–3.1s |
| 热进程：启动后第 1 次调用 | 约 2.6–2.8s（含常驻进程启动） |
| 热进程：之后每次 | **约 0.49–0.54s** |

原理：常驻进程只加载一次模型；每次请求新建一条 WebSocket，发
`4 字节采样率 + 4 字节字节数 + float32 PCM`，收一行 JSON。

开关与回退：
- `ASR_WARM=0`：强制走 CLI（省内存，慢）；
- 热进程缺失/崩溃/超时：自动回退 CLI，本进程不再重试（`status().warm.dead` 可查）；
- Linux 包若只带 `sherpa-onnx-offline`（没有 websocket server），自动走 CLI，不影响可用性。
