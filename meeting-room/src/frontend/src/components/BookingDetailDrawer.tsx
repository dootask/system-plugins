import { useEffect, useState } from 'react'
import {
  BookingDetailActions,
  BookingDetailBody,
} from '#/components/BookingDetailContent'
import { Drawer } from '#/components/Drawer'
import { useT } from '#/lib/i18n'
import type {
  AuthUser,
  BookingDTO,
  PublicSettings,
  RoomDTO,
} from '#/lib/types'

interface BookingDetailDrawerProps {
  open: boolean
  booking: BookingDTO | null
  rooms: Array<RoomDTO>
  currentUser: AuthUser | null
  settings: PublicSettings
  nowMs: number
  onClose: () => void
  onChanged: (updated?: BookingDTO) => void
  onEdit: (booking: BookingDTO) => void
}

export function BookingDetailDrawer({
  open,
  booking,
  rooms,
  currentUser,
  settings,
  nowMs,
  onClose,
  onChanged,
  onEdit,
}: BookingDetailDrawerProps) {
  const t = useT()
  // 缓存最近一次非空预约，确保关闭退场动画期间内容完整不闪白
  const [renderedBooking, setRenderedBooking] = useState<BookingDTO | null>(
    booking,
  )

  useEffect(() => {
    if (booking) {
      setRenderedBooking(booking)
    }
  }, [booking])

  const activeBooking = booking ?? renderedBooking
  const room = activeBooking
    ? rooms.find((r) => r.id === activeBooking.roomId)
    : undefined

  return (
    <Drawer
      open={open && Boolean(booking)}
      title={t('detail.title')}
      onClose={onClose}
      footer={
        activeBooking ? (
          <BookingDetailActions
            booking={activeBooking}
            room={room}
            currentUser={currentUser}
            settings={settings}
            nowMs={nowMs}
            onChanged={onChanged}
            onEdit={onEdit}
            onClose={onClose}
          />
        ) : null
      }
    >
      {activeBooking ? (
        <BookingDetailBody
          booking={activeBooking}
          room={room}
          currentUser={currentUser}
          settings={settings}
          nowMs={nowMs}
        />
      ) : null}
    </Drawer>
  )
}
