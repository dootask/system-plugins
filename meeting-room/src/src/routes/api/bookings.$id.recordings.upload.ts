import { createFileRoute } from '@tanstack/react-router'
import { handleUploadRecording } from '#/lib/handlers/artifacts'

export const Route = createFileRoute('/api/bookings/$id/recordings/upload')({
  server: {
    handlers: {
      POST: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleUploadRecording(request, params.id),
    },
  },
})
