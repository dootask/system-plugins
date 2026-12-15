import { createFileRoute } from '@tanstack/react-router'
import { handleGetBookingArtifacts } from '#/lib/handlers/artifacts'

export const Route = createFileRoute('/api/bookings/$id/artifacts')({
  server: {
    handlers: {
      GET: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleGetBookingArtifacts(request, params.id),
    },
  },
})
