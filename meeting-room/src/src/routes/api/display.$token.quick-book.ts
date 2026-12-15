import { createFileRoute } from '@tanstack/react-router'
import { handleDisplayQuickBook } from '#/lib/handlers/display'

export const Route = createFileRoute('/api/display/$token/quick-book')({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { token: string }
      }) => handleDisplayQuickBook(request, params.token),
    },
  },
})
