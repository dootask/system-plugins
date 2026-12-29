import { createContext, useContext } from 'react'

export interface WorkbenchCounts {
  todo: number
  done: number
  cc: number
  mine: number
}

export interface WorkbenchContextValue {
  isAdmin: boolean
  counts: WorkbenchCounts
  refreshCounts: () => void
  listRefreshTick: number
  bumpListRefresh: () => void
  openStartDrawer: (defId: number) => void
  openDetailDrawer: (instId: number) => void
}

const DEFAULT_COUNTS: WorkbenchCounts = {
  todo: 0,
  done: 0,
  cc: 0,
  mine: 0,
}

export const WorkbenchContext = createContext<WorkbenchContextValue>({
  isAdmin: false,
  counts: DEFAULT_COUNTS,
  refreshCounts: () => {},
  listRefreshTick: 0,
  bumpListRefresh: () => {},
  openStartDrawer: () => {},
  openDetailDrawer: () => {},
})

export function useWorkbench(): WorkbenchContextValue {
  return useContext(WorkbenchContext)
}
