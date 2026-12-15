import { createFileRoute } from '@tanstack/react-router'
import {
  handleGetBooking,
  handleUpdateBooking,
} from '#/lib/handlers/bookings'

export const Route = createFileRoute('/api/bookings/$id')({
  server: {
    handlers: {
      GET: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleGetBooking(request, params.id),
      PATCH: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string }
      }) => handleUpdateBooking(request, params.id),
    },
  },
})
