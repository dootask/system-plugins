import { createFileRoute } from '@tanstack/react-router'
import { handleGetDisplay } from '#/lib/handlers/display'

export const Route = createFileRoute('/api/display/$token')({
  server: {
    handlers: {
      GET: ({
        request,
        params,
      }: {
        request: Request
        params: { token: string }
      }) => handleGetDisplay(request, params.token),
    },
  },
})
