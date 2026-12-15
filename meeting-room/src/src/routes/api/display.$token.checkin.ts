import { createFileRoute } from '@tanstack/react-router'
import { handleDisplayCheckin } from '#/lib/handlers/display'

export const Route = createFileRoute('/api/display/$token/checkin')({
  server: {
    handlers: {
      POST: ({ params }: { params: { token: string } }) =>
        handleDisplayCheckin(params.token),
    },
  },
})
