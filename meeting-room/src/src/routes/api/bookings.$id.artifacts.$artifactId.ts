import { createFileRoute } from '@tanstack/react-router'
import { handleDeleteBookingArtifact } from '#/lib/handlers/artifacts'

export const Route = createFileRoute('/api/bookings/$id/artifacts/$artifactId')(
  {
    server: {
      handlers: {
        DELETE: ({
          request,
          params,
        }: {
          request: Request
          params: { id: string; artifactId: string }
        }) =>
          handleDeleteBookingArtifact(request, params.id, params.artifactId),
      },
    },
  },
)
