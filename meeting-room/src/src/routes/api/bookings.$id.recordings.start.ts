import { createFileRoute } from '@tanstack/react-router'
import { handleStartRecording } from '#/lib/handlers/artifacts'

export const Route = createFileRoute('/api/bookings/$id/recordings/start')({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleStartRecording(request, params.id),
    },
  },
})
