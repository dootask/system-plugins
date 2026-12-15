import { createFileRoute } from '@tanstack/react-router'
import { handleGetSettings, handlePatchSettings } from '#/lib/handlers/system'

export const Route = createFileRoute('/api/settings')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleGetSettings(request),
      PATCH: ({ request }: { request: Request }) =>
        handlePatchSettings(request),
    },
  },
})
