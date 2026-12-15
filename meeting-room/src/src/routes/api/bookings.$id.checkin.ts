import { createFileRoute } from '@tanstack/react-router'
import { handleCheckinBooking } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/bookings/$id/checkin')({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleCheckinBooking(request, params.id),
    },
  },
})
