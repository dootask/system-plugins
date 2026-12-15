import { createFileRoute } from '@tanstack/react-router'
import { handlePatchSummaryActionItem } from '#/lib/handlers/artifacts'

export const Route = createFileRoute(
  '/api/bookings/$id/summary/action-items/$itemId',
)({
  server: {
    handlers: {
      PATCH: ({
        request,
        params,
      }: {
        request: Request
        params: { id: string; itemId: string }
      }) =>
        handlePatchSummaryActionItem(request, params.id, params.itemId),
    },
  },
})
