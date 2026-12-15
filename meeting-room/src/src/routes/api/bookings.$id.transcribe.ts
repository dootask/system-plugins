import { createFileRoute } from '@tanstack/react-router'
import { handleTranscribeBooking } from '#/lib/handlers/artifacts'

export const Route = createFileRoute('/api/bookings/$id/transcribe')({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleTranscribeBooking(request, params.id),
    },
  },
})
