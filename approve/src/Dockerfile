# syntax=docker/dockerfile:1.6

# ---- frontend builder (Node 22 Vite SPA + .br/.gz) ----
FROM node:22-alpine AS web
WORKDIR /app
RUN corepack enable pnpm

COPY package.json pnpm-lock.yaml ./
RUN CI=true pnpm install --frozen-lockfile

COPY index.html tsconfig.json tsr.config.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN pnpm generate-routes && pnpm build

# ---- backend builder (Go static single binary) ----
FROM golang:1.25-bookworm AS server
ARG TARGETOS=linux
ARG TARGETARCH=amd64
WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download

COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -trimpath -ldflags="-s -w" -o /out/approve-server ./cmd/server

# ---- runtime (Alpine single-process non-root) ----
FROM alpine:3.20 AS runner
RUN apk add --no-cache ca-certificates tzdata \
    && adduser -D -H -u 10001 app \
    && mkdir -p /app/data \
    && chown -R app:app /app

WORKDIR /app
ENV PORT=3000 \
    APPROVE_DATA_DIR=/app/data \
    STATIC_DIR=/app/dist

COPY --from=server /out/approve-server ./approve-server
COPY --from=web /app/dist ./dist

EXPOSE 3000
USER app
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD ["/app/approve-server", "-healthcheck"]
ENTRYPOINT ["/app/approve-server"]
