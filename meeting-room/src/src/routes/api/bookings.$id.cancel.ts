import { createFileRoute } from '@tanstack/react-router'
import { handleCancelBooking } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/bookings/$id/cancel')({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleCancelBooking(request, params.id),
    },
  },
})
