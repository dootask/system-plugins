# syntax=docker/dockerfile:1.6

# ---- frontend builder (Vite SPA + .br/.gz) ----
FROM node:22-alpine AS web
WORKDIR /app
RUN corepack enable pnpm

COPY package.json pnpm-lock.yaml ./
RUN CI=true pnpm install --frozen-lockfile

COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN pnpm build

# ---- backend builder (Go single binary) ----
FROM golang:1.25-bookworm AS server
ARG TARGETOS=linux
ARG TARGETARCH=amd64
WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download

COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -trimpath -ldflags="-s -w" -o /out/search-dashboard ./cmd/server

# ---- runtime (Alpine single-process) ----
FROM alpine:3.20 AS runner
RUN apk add --no-cache ca-certificates tzdata \
    && adduser -D -H -u 10001 app

WORKDIR /app
ENV PORT=3000 \
    STATIC_DIR=/app/dist

COPY --from=server /out/search-dashboard ./search-dashboard
COPY --from=web /app/dist ./dist

EXPOSE 3000
USER app
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD ["/app/search-dashboard", "-healthcheck"]
ENTRYPOINT ["/app/search-dashboard"]
