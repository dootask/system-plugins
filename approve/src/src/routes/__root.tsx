import { Outlet, createRootRoute } from '@tanstack/react-router'
import { AppShell } from '#/components/app-shell'
import { KeepAliveViews } from '#/components/keep-alive'
import { LocaleProvider } from '#/lib/i18n/context'

export const Route = createRootRoute({
  component: RootLayout,
})

function RootLayout() {
  return (
    <LocaleProvider>
      <AppShell>
        <KeepAliveViews />
        <Outlet />
      </AppShell>
    </LocaleProvider>
  )
}
