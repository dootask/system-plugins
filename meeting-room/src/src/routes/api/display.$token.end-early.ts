import { createFileRoute } from '@tanstack/react-router'
import { handleDisplayEndEarly } from '#/lib/handlers/display'

export const Route = createFileRoute('/api/display/$token/end-early')({
  server: {
    handlers: {
      POST: ({ params }: { params: { token: string } }) =>
        handleDisplayEndEarly(params.token),
    },
  },
})
