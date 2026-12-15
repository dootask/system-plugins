import { createFileRoute } from '@tanstack/react-router'
import { handleCreateRoom, handleListRooms } from '#/lib/handlers/rooms'

export const Route = createFileRoute('/api/rooms')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleListRooms(request),
      POST: ({ request }: { request: Request }) => handleCreateRoom(request),
    },
  },
})
