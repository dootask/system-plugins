import { createFileRoute } from '@tanstack/react-router'
import { handleUploadRecordingChunk } from '#/lib/handlers/artifacts'

export const Route = createFileRoute(
  '/api/bookings/$id/recordings/$artifactId/chunks',
)({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string; artifactId: string }
      }) =>
        handleUploadRecordingChunk(request, params.id, params.artifactId),
    },
  },
})
