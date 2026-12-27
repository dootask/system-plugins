## Improved
- Migrated backend from Node.js / TanStack Start / Nitro to a single-binary MoonBit 1.0 Native server with SQLite WAL, keeping 100% compatibility with existing databases, APIs, recording chunk upload/merging, AI transcription, structured minutes, and scheduled reminders.
- Switched frontend to a pre-compressed (.br/.gz) Vite SPA served directly by the MoonBit backend with strict cache headers (`no-cache` for HTML, `immutable` for `/assets/*`, `404` + `no-store` for missing resources).
- Replaced full Debian ffmpeg with a minimal audio-only ffmpeg/ffprobe build on distroless runtime, dramatically reducing container image size and resident memory footprint.
