import { createFileRoute } from '@tanstack/react-router'
import { handleGetBookingContext } from '#/lib/handlers/artifacts'

export const Route = createFileRoute('/api/bookings/$id/context')({
  server: {
    handlers: {
      GET: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleGetBookingContext(request, params.id),
    },
  },
})
