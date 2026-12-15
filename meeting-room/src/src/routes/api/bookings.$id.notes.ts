import { createFileRoute } from '@tanstack/react-router'
import { handlePutBookingNotes } from '#/lib/handlers/artifacts'

export const Route = createFileRoute('/api/bookings/$id/notes')({
  server: {
    handlers: {
      PUT: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handlePutBookingNotes(request, params.id),
    },
  },
})
