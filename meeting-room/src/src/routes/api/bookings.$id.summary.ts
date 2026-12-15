import { createFileRoute } from '@tanstack/react-router'
import { handleSaveBookingSummary } from '#/lib/handlers/artifacts'

export const Route = createFileRoute('/api/bookings/$id/summary')({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleSaveBookingSummary(request, params.id),
    },
  },
})
