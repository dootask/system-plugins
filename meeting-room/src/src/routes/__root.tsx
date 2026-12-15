import type { ReactNode } from 'react'
import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
  useRouterState,
} from '@tanstack/react-router'
import { Toaster } from 'sonner'
import { StandaloneConfirmHost } from '#/components/ConfirmDialog'
import { FloatingRecordingBar } from '#/components/FloatingRecordingBar'
import { DooTaskProvider, useDooTask } from '#/lib/dootask'
import { LocaleProvider } from '#/lib/i18n'
import { RecordingManagerProvider } from '#/lib/recording-manager'

import appCss from '../styles.css?url'

const THEME_INIT_SCRIPT = `(function(){try{var qp=new URLSearchParams(window.location.search).get('theme');var stored=window.localStorage.getItem('meeting-room:theme');var mode=(qp==='light'||qp==='dark'||qp==='auto')?qp:((stored==='light'||stored==='dark'||stored==='auto')?stored:'auto');var prefersDark=window.matchMedia('(prefers-color-scheme: dark)').matches;var resolved=mode==='auto'?(prefersDark?'dark':'light'):mode;var root=document.documentElement;root.classList.remove('light','dark');root.classList.add(resolved);root.style.colorScheme=resolved;}catch(e){}})();`

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1, viewport-fit=cover',
      },
      { title: 'Meeting Rooms' },
    ],
    links: [{ rel: 'stylesheet', href: appCss }],
  }),
  component: RootLayout,
  shellComponent: RootDocument,
})

function AppToaster() {
  const { theme } = useDooTask()
  return (
    <Toaster
      position="bottom-center"
      theme={theme}
      richColors
      toastOptions={{
        style: {
          marginBottom: 'var(--safe-bottom)',
        },
      }}
    />
  )
}

function RootLayout() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const isDisplayRoute = pathname.includes('/display/')

  return (
    <LocaleProvider>
      <DooTaskProvider skipHost={isDisplayRoute}>
        <RecordingManagerProvider>
          <Outlet />
          {!isDisplayRoute ? <FloatingRecordingBar /> : null}
          <StandaloneConfirmHost />
          <AppToaster />
        </RecordingManagerProvider>
      </DooTaskProvider>
    </LocaleProvider>
  )
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <HeadContent />
      </head>
      <body className="font-sans antialiased">
        {children}
        <Scripts />
      </body>
    </html>
  )
}
