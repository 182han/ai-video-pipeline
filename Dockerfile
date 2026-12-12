# ==========================================
# AI 长视频自动生成流水线 - 容器镜像
# ==========================================
# 推荐用法（服务器/交付）：用同目录的 docker-compose.yml
#   docker compose up -d --build
#
# 单容器手动跑：
#   docker build -t ai-video-pipeline .
#   docker run -d -p 3001:3001 --env-file .env ai-video-pipeline
#
# 端口口径：全仓库统一 3001（config.js 默认值 / .env / 启动脚本 / 本文档）。
# Hugging Face Spaces 部署时，README 的 app_port 也必须是 3001。
# ==========================================

# 基础镜像默认用官方名（可移植）。国内/内网 docker.io 常拉不动，
# 用 --build-arg NODE_BASE=... 或写进 .env 覆盖；
# docker-compose.yml 已接线，默认走内网的 hub.1panel.dev registry 镜像（那是验证过的路径）。
ARG NODE_BASE=node:20-slim
FROM ${NODE_BASE}

# apt 国内源（方案来自运维，2026-11-24）。
# sources.list 在本目录，随构建上下文一起 COPY 进镜像；
# 官方 bookworm 镜像用的是 deb822 的 /etc/apt/sources.list.d/debian.sources，
# 不删掉的话两份源会同时生效、索引下两遍，所以显式删除。
# 换源理由与实测对比见 docs/spec/changelog.md 的 2026-11-24 那一节。
COPY sources.list /etc/apt/
RUN rm -f /etc/apt/sources.list.d/debian.sources

# ffmpeg 是硬依赖（拼接/转码/质检都要用），必须装进镜像。
# 第一条 grep 是守卫：sources.list 里的套件名必须等于基础镜像的 VERSION_CODENAME
# （node:20-slim = bookworm，node:22/24-slim = trixie）。不一致就立刻失败——
# 否则 apt 会去 trixie 找 ffmpeg，把 trixie 的 libc6 / t64 包一起装进来，
# 得到一个「12 与 13 混合」的镜像：构建不报错，但体积、可维护性、运行时都不可控。
RUN set -eu; \
    grep -q "^deb .*$(sed -n 's/^VERSION_CODENAME=//p' /etc/os-release) " /etc/apt/sources.list \
        || { echo 'ERROR: sources.list 的套件名与基础镜像不一致：' >&2; \
             grep -E '^(deb|VERSION_CODENAME)' /etc/apt/sources.list /etc/os-release >&2; \
             exit 1; }; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      ffmpeg \
      ca-certificates; \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 先装依赖，利用 Docker 层缓存。
#
# 已知缺口（2026-11-23 复核）：仓库里的 package-lock.json 停在 2026-10-13，
# 缺 pg 与 @aws-sdk/client-s3，因此：
#   · 不能用 npm ci（会报 lock 与 package.json 不同步，构建直接失败）
#   · 这里只 COPY package.json，由 npm install 按 package.json 解析依赖
# 想要可复现构建：先在装有 npm 的机器上重新生成锁文件，再把本行改回 npm ci。
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

# 再拷代码。
# .dockerignore 已排除：node_modules、运行时产物（clips/output/data 下的用户数据）、
# 本机凭据（.env、data/users.json、data/budget.json）、Windows 那份 ASR 包（tools/asr/sherpa-win）。
# 注意：tools/asr/model-sensevoice-int8 + tools/asr/sherpa-linux 是**要进镜像**的（离线语音用）。
COPY . .

# 2026-12-12：Linux 静态二进制从 Windows 构建上下文拷进镜像时可能丢掉执行位，
# 显式补 chmod；没有 Linux 包时跳过（不阻断构建），asr.status() 会如实报 available:false。
RUN if [ -d tools/asr/sherpa-linux ]; then \
      chmod +x tools/asr/sherpa-linux/*/bin/sherpa-onnx-offline; \
    fi

# 运行时目录。
# 容器内是临时盘：正式部署请用 docker-compose.yml 的卷挂载，
# 或者接对象存储（STORAGE_DRIVER=supabase|s3）。
RUN mkdir -p clips output data/tasks data/trash data/library data/photos \
      data/projects data/thumbnails data/logs data/recycle data/tmp

ENV NODE_ENV=production
ENV PORT=3001
# 镜像内 ffmpeg 由 apt 装在 /usr/bin，这里显式给绝对路径，别留空。
# 2026-11-24 事故：留空 → config.FFMPEG_PATH='' → 手动调色（photoAdjust）与
# 出图自动调色（autoGrade）拼出 "" 命令，线上报「调色失败：缺少 ffmpegPath」。
ENV FFMPEG_PATH=/usr/bin/ffmpeg
ENV FFPROBE_PATH=/usr/bin/ffprobe

EXPOSE 3001

# 健康检查打 /healthz（只回 {"ok":true}）。
# 不要用 /api/status：它会返回 pid、启动时间、模型名，不适合作为对外探活端点。
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
