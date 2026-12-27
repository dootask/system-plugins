export type DataType = 'msg' | 'file' | 'task' | 'project' | 'user'

export interface CoverageRow {
  type: DataType
  source: number
  indexed: number
  pointer: number
  maxId: number
  percent: number
  state: 'synced' | 'syncing' | 'offline' | 'unloaded' | 'missing'
  ratePerMin: number | null
  etaMinutes: number | null
}

export interface SyncTaskRow {
  key: string
  running: boolean
  startedAt: string | null
  ageSec: number | null
  stuck: boolean
}

export interface DashboardStatus {
  now: number
  engine: {
    online: boolean
    version: string
    uptimeSec: number
    diskBytes: number
  }
  vectorService: {
    reachable: boolean
    latencyMs: number | null
    model: string | null
    dims: number | null
    cachedModel: string | null
    storedModel: string | null
    schemaMarker: boolean
  }
  totals: {
    indexed: number
    ratePerMin: number | null
    history: Array<{ t: number; total: number }>
  }
  coverage: Array<CoverageRow>
  syncTasks: Array<SyncTaskRow>
  cron: { lastRunAgoSec: number | null; healthy: boolean }
  failures: {
    total: number
    byType: Record<string, number>
    oldestAgeSec: number | null
    etaSec: number
  }
}
