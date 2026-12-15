import { createFileRoute } from '@tanstack/react-router'
import { handleAvailableRooms } from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/bookings/available')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleAvailableRooms(request),
    },
  },
})
