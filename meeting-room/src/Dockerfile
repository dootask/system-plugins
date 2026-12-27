# syntax=docker/dockerfile:1.7
# Multi-stage dual-arch (linux/amd64, linux/arm64) Dockerfile for DooTask Meeting Rooms
# Build context: ./src

# Stage 1: Build React 19 + Vite + Tailwind v4 SPA frontend (runs natively on host arch)
FROM --platform=$BUILDPLATFORM node:22-slim AS frontend-builder

WORKDIR /build/frontend

RUN npm install -g pnpm@10

COPY frontend/package.json frontend/pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile || pnpm install

COPY frontend/ ./
RUN pnpm build
RUN node -e 'const fs=require("fs"),path=require("path"),zlib=require("zlib");const exts=new Set([".js",".mjs",".css",".html",".svg",".wasm",".json"]);function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())walk(p);else if(exts.has(path.extname(e.name).toLowerCase())){const b=fs.readFileSync(p);if(b.length<1024)continue;const br=zlib.brotliCompressSync(b,{params:{[zlib.constants.BROTLI_PARAM_QUALITY]:11}});if(br.length<b.length)fs.writeFileSync(p+".br",br);const gz=zlib.gzipSync(b,{level:9});if(gz.length<b.length)fs.writeFileSync(p+".gz",gz);}}}walk("dist");'

# Stage 2: Build minimal audio-only ffmpeg + ffprobe (no video/X11/GPU bloat, ~6 MB stripped)
FROM debian:bookworm-slim AS ffmpeg-builder

ARG FFMPEG_VERSION=7.1.1

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    ca-certificates \
    curl \
    xz-utils \
    pkg-config \
    nasm \
    libmp3lame-dev \
    libopus-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /tmp/ffmpeg
RUN curl -fsSL "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" \
    | tar -xJ --strip-components=1

# Force pkg-config / linker to pick static libmp3lame.a and libopus.a so runtime only needs libc/libm
RUN rm -f /usr/lib/*/libmp3lame.so* /usr/lib/*/libopus.so* && \
    ./configure \
      --prefix=/usr/local \
      --pkg-config-flags="--static" \
      --disable-everything \
      --disable-network \
      --disable-doc \
      --disable-debug \
      --disable-avdevice \
      --disable-swscale \
      --disable-postproc \
      --disable-autodetect \
      --disable-zlib \
      --disable-bzlib \
      --disable-lzma \
      --disable-iconv \
      --enable-small \
      --enable-ffmpeg \
      --enable-ffprobe \
      --enable-libmp3lame \
      --enable-libopus \
      --enable-protocol=file,pipe \
      --enable-demuxer=concat,matroska,mov,mp3,ogg,wav,flac,aac,amr,mpegts,mpegps \
      --enable-muxer=webm,matroska,mp3,ogg,mp4,ipod,adts,wav,segment \
      --enable-decoder=opus,vorbis,mp3,mp3float,mp2,mp2float,aac,flac,amrnb,amrwb,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s32le,pcm_f32le,pcm_u8,pcm_alaw,pcm_mulaw,alac \
      --enable-encoder=libmp3lame,libopus,aac,pcm_s16le \
      --enable-parser=aac,flac,mpegaudio,opus,vorbis \
      --enable-filter=aresample,aformat,anull,asetpts \
      --enable-bsf=aac_adtstoasc,null && \
    make -j"$(nproc)" && \
    make install && \
    strip /usr/local/bin/ffmpeg /usr/local/bin/ffprobe && \
    ldd /usr/local/bin/ffmpeg && \
    /usr/local/bin/ffmpeg -version && \
    /usr/local/bin/ffprobe -version

# Stage 3: Build 100% MoonBit 1.0 Native single-binary backend (target arch: amd64 / arm64)
FROM debian:bookworm-slim AS backend-builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    git \
    ca-certificates \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://cli.moonbitlang.com/install/unix.sh | bash
ENV PATH="/root/.moon/bin:${PATH}"

WORKDIR /build

COPY packages/ ./packages/
COPY backend/ ./backend/

WORKDIR /build/backend

RUN moon update && moon build --target native --release cmd/server && \
    BIN="$(find _build/native/release -path '*/cmd/server/server.exe' -o -path '*/cmd/server/server' | head -n 1)" && \
    test -n "$BIN" && \
    cp "$BIN" /build/server && \
    strip /build/server && \
    chmod +x /build/server

# Stage 4: Minimal distroless runtime image (< 40 MB with full audio-only ffmpeg + ffprobe)
FROM gcr.io/distroless/cc-debian12 AS runner

WORKDIR /app

COPY --from=backend-builder /build/server /app/server
COPY --from=frontend-builder /build/frontend/dist /app/public
COPY --from=ffmpeg-builder /usr/local/bin/ffmpeg /usr/local/bin/ffmpeg
COPY --from=ffmpeg-builder /usr/local/bin/ffprobe /usr/local/bin/ffprobe

ENV PORT=3000 \
    DATA_DIR=/app/data \
    STATIC_DIR=/app/public \
    PATH="/usr/local/bin:/usr/bin:/bin"

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["/app/server", "--healthcheck"]

ENTRYPOINT ["/app/server"]
