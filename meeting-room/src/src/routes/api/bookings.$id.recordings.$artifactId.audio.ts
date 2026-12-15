import { createFileRoute } from '@tanstack/react-router'
import { handleStreamRecordingAudio } from '#/lib/handlers/artifacts'

export const Route = createFileRoute(
  '/api/bookings/$id/recordings/$artifactId/audio',
)({
  server: {
    handlers: {
      GET: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string; artifactId: string }
      }) =>
        handleStreamRecordingAudio(request, params.id, params.artifactId),
    },
  },
})
