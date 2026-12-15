import { createFileRoute } from '@tanstack/react-router'
import { handleShareBookingSummary } from '#/lib/handlers/artifacts'

export const Route = createFileRoute('/api/bookings/$id/summary/share')({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleShareBookingSummary(request, params.id),
    },
  },
})
