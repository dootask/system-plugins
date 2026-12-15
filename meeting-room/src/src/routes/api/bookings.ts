import { createFileRoute } from '@tanstack/react-router'
import {
  handleCreateBooking,
  handleListBookings,
} from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/bookings')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleListBookings(request),
      POST: ({ request }: { request: Request }) => handleCreateBooking(request),
    },
  },
})
