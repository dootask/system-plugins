## Changed
- Rewrote the backend as a lightweight Go single binary (pure-Go SQLite with WAL mode, Excelize XLSX export, streaming ZIP backup/restore, and legacy MySQL migration) with 100% database, API, and workflow state-machine compatibility
- Switched the frontend from TanStack Start / Nitro SSR to a pure Vite SPA with pre-compressed `.br` / `.gz` static asset serving and immutable caching
- Significantly reduced Docker image size and runtime memory footprint

## Security
- Enforced strict 401 authentication across all protected `/api/*` endpoints and 403 authorization on all administrator endpoints
- Added strict path-traversal rejection and `Cache-Control: no-store` on missing static assets
