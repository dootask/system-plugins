import { Toaster } from 'sonner'
import { StandaloneConfirmHost } from '#/components/ConfirmDialog'
import { FloatingRecordingBar } from '#/components/FloatingRecordingBar'
import { DooTaskProvider, useDooTask } from '#/lib/dootask'
import { LocaleProvider } from '#/lib/i18n'
import { RecordingManagerProvider } from '#/lib/recording-manager'
import { SpaRouterProvider, useSpaLocation } from '#/lib/spa-router'
import { BookingDetailPage } from '#/pages/BookingDetailPage'
import { DisplayPage } from '#/pages/DisplayPage'
import { HomePage } from '#/pages/HomePage'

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

function parseBookingIdFromSearch(search: string): number | undefined {
  const raw = new URLSearchParams(search).get('id')
  if (raw && /^\d+$/.test(raw.trim())) {
    const n = Number.parseInt(raw.trim(), 10)
    if (n > 0) return n
  }
  return undefined
}

function parseDisplayToken(relativePath: string): string | null {
  const m = /^\/display\/([^/]+)\/?$/.exec(relativePath)
  if (!m) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return m[1]
  }
}

function AppShell() {
  const { relativePath, search } = useSpaLocation()
  const displayToken = parseDisplayToken(relativePath)
  const isDisplayRoute = displayToken !== null
  const isBookingsRoute =
    relativePath === '/bookings' || relativePath === '/bookings/'

  return (
    <LocaleProvider>
      <DooTaskProvider skipHost={isDisplayRoute}>
        <RecordingManagerProvider>
          {isDisplayRoute ? (
            <DisplayPage token={displayToken} />
          ) : isBookingsRoute ? (
            <BookingDetailPage bookingId={parseBookingIdFromSearch(search)} />
          ) : (
            <HomePage />
          )}
          {!isDisplayRoute ? <FloatingRecordingBar /> : null}
          <StandaloneConfirmHost />
          <AppToaster />
        </RecordingManagerProvider>
      </DooTaskProvider>
    </LocaleProvider>
  )
}

export function App() {
  return (
    <SpaRouterProvider>
      <AppShell />
    </SpaRouterProvider>
  )
}
