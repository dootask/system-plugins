import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react'
import type { ReactNode } from 'react'

export const APP_BASE_PATH = '/apps/meeting-room'

export interface SpaLocation {
  pathname: string
  relativePath: string
  search: string
}

export interface NavigateOptions {
  to: '/' | '/bookings' | string
  search?: Record<string, string | number | undefined>
  replace?: boolean
}

function stripBasePath(pathname: string): string {
  if (pathname === APP_BASE_PATH || pathname === `${APP_BASE_PATH}/`) {
    return '/'
  }
  if (pathname.startsWith(`${APP_BASE_PATH}/`)) {
    return pathname.slice(APP_BASE_PATH.length) || '/'
  }
  return pathname || '/'
}

function readWindowLocation(): SpaLocation {
  const pathname = window.location.pathname || '/'
  return {
    pathname,
    relativePath: stripBasePath(pathname),
    search: window.location.search || '',
  }
}

function buildTargetUrl(opts: NavigateOptions): string {
  const usesPrefix =
    window.location.pathname === APP_BASE_PATH ||
    window.location.pathname.startsWith(`${APP_BASE_PATH}/`)
  const cleanTo = opts.to.startsWith('/') ? opts.to : `/${opts.to}`
  const basePath = usesPrefix
    ? cleanTo === '/'
      ? `${APP_BASE_PATH}/`
      : `${APP_BASE_PATH}${cleanTo}`
    : cleanTo

  const sp = new URLSearchParams()
  if (opts.search) {
    for (const [k, v] of Object.entries(opts.search)) {
      if (v !== undefined && v !== '') {
        sp.set(k, String(v))
      }
    }
  }
  // Preserve host theme/lang query params across in-app navigation when not overridden
  const cur = new URLSearchParams(window.location.search)
  for (const key of ['theme', 'lang']) {
    const val = cur.get(key)
    if (val && !sp.has(key)) {
      sp.set(key, val)
    }
  }
  const qs = sp.toString()
  return qs ? `${basePath}?${qs}` : basePath
}

interface SpaRouterContextValue {
  location: SpaLocation
  navigate: (opts: NavigateOptions) => void
}

const SpaRouterContext = createContext<SpaRouterContextValue>({
  location: { pathname: '/', relativePath: '/', search: '' },
  navigate: () => {},
})

export function SpaRouterProvider({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState<SpaLocation>(() =>
    readWindowLocation(),
  )

  useEffect(() => {
    const onPopState = () => setLocation(readWindowLocation())
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const navigate = useCallback((opts: NavigateOptions) => {
    const target = buildTargetUrl(opts)
    if (opts.replace) {
      window.history.replaceState(null, '', target)
    } else {
      window.history.pushState(null, '', target)
    }
    setLocation(readWindowLocation())
  }, [])

  const value = useMemo(() => ({ location, navigate }), [location, navigate])
  return (
    <SpaRouterContext.Provider value={value}>
      {children}
    </SpaRouterContext.Provider>
  )
}

export function useSpaLocation(): SpaLocation {
  return useContext(SpaRouterContext).location
}

export function useSpaNavigate(): (opts: NavigateOptions) => void {
  return useContext(SpaRouterContext).navigate
}
