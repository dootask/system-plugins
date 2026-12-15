import { createFileRoute } from '@tanstack/react-router'
import { handleEndBookingEarly } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/bookings/$id/end-early')({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleEndBookingEarly(request, params.id),
    },
  },
})
