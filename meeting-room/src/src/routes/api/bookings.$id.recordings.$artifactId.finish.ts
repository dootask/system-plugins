import { createFileRoute } from '@tanstack/react-router'
import { handleFinishRecording } from '#/lib/handlers/artifacts'

export const Route = createFileRoute(
  '/api/bookings/$id/recordings/$artifactId/finish',
)({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string; artifactId: string }
      }) => handleFinishRecording(request, params.id, params.artifactId),
    },
  },
})
