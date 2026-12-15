import { createFileRoute } from '@tanstack/react-router'
import { handleDeleteRoom, handleUpdateRoom } from '#/lib/handlers/rooms'

export const Route = createFileRoute('/api/rooms/$id')({
  server: {
    handlers: {
      PATCH: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleUpdateRoom(request, params.id),
      DELETE: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleDeleteRoom(request, params.id),
    },
  },
})
