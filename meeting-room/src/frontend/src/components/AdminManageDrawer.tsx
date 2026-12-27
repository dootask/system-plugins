import { useCallback, useEffect, useState } from 'react'
import {
  Copy,
  ExternalLink,
  ImagePlus,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react'
import { Drawer } from '#/components/Drawer'
import {
  ApiError,
  createRoomApi,
  deleteRoomApi,
  fetchRooms,
  fetchSettings,
  patchSettings,
  updateRoomApi,
} from '#/lib/api'
import { buildDisplayUrl, copyTextToClipboard } from '#/lib/client-time'
import {
  confirmDialog,
  pickRoomImage,
  toastError,
  toastSuccess,
} from '#/lib/dootask'
import { useT } from '#/lib/i18n'
import type { GlobalSettings, RoomDTO } from '#/lib/types'

interface AdminManageDrawerProps {
  open: boolean
  onClose: () => void
  onMutated: () => void
}

interface RoomFormState {
  id: number | null
  name: string
  floor: string
  capacity: number
  tags: Array<string>
  tagDraft: string
  description: string
  imageUrl: string
  openStart: string
  openEnd: string
  sortOrder: number
  enabled: boolean
}

const EMPTY_FORM: RoomFormState = {
  id: null,
  name: '',
  floor: '',
  capacity: 6,
  tags: [],
  tagDraft: '',
  description: '',
  imageUrl: '',
  openStart: '08:00',
  openEnd: '20:00',
  sortOrder: 0,
  enabled: true,
}

const DEFAULT_TAG_PRESET_KEYS = [
  'admin.tagPreset.screen',
  'admin.tagPreset.whiteboard',
  'admin.tagPreset.video',
  'admin.tagPreset.audio',
  'admin.tagPreset.phoneBooth',
] as const

export function AdminManageDrawer({
  open,
  onClose,
  onMutated,
}: AdminManageDrawerProps) {
  const t = useT()

  const [rooms, setRooms] = useState<Array<RoomDTO>>([])
  const [settings, setSettings] = useState<GlobalSettings>({
    autoReleaseEnabled: false,
    autoReleaseMinutes: 15,
    maxDurationMinutes: 240,
    maxAdvanceDays: 30,
  })
  const [loading, setLoading] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [editingForm, setEditingForm] = useState<RoomFormState | null>(null)
  const [savingRoom, setSavingRoom] = useState(false)
  const [expandedTabletRoomId, setExpandedTabletRoomId] = useState<
    number | null
  >(null)

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [roomsRes, settingsRes] = await Promise.all([
        fetchRooms({ includeDisabled: true }),
        fetchSettings(),
      ])
      setRooms(roomsRes.items)
      setSettings(settingsRes.settings)
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    if (!open) {
      setEditingForm(null)
      setExpandedTabletRoomId(null)
      return
    }
    void loadAll()
  }, [open, loadAll])

  const openCreateForm = () => {
    setEditingForm({
      ...EMPTY_FORM,
      sortOrder: rooms.length * 10,
    })
  }

  const openEditForm = (room: RoomDTO) => {
    setEditingForm({
      id: room.id,
      name: room.name,
      floor: room.floor,
      capacity: room.capacity,
      tags: [...room.tags],
      tagDraft: '',
      description: room.description,
      imageUrl: room.imageUrl,
      openStart: room.openStart,
      openEnd: room.openEnd,
      sortOrder: room.sortOrder,
      enabled: room.enabled,
    })
  }

  const handleToggleRoom = async (room: RoomDTO) => {
    try {
      const res = await updateRoomApi(room.id, { enabled: !room.enabled })
      setRooms((prev) => prev.map((r) => (r.id === room.id ? res.item : r)))
      void toastSuccess(
        res.item.enabled
          ? t('admin.roomEnabled', { name: res.item.name })
          : t('admin.roomDisabled', { name: res.item.name }),
      )
      onMutated()
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    }
  }

  const handleCopyDisplayUrl = async (room: RoomDTO) => {
    if (!room.displayToken) return
    const url = buildDisplayUrl(room.displayToken)
    await copyTextToClipboard(url)
    void toastSuccess(t('admin.displayUrlCopied', { name: room.name }))
  }

  const handleOpenDisplayUrl = (room: RoomDTO) => {
    if (!room.displayToken) return
    const url = buildDisplayUrl(room.displayToken)
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  const handleResetDisplayToken = async (room: RoomDTO) => {
    const ok = await confirmDialog({
      title: t('admin.resetTokenConfirmTitle'),
      content: t('admin.resetTokenConfirmDesc'),
      okText: t('admin.resetDisplayToken'),
      cancelText: t('common.cancel'),
      okType: 'warning',
    })
    if (!ok) return
    try {
      const res = await updateRoomApi(room.id, { regenerateDisplayToken: true })
      setRooms((prev) => prev.map((r) => (r.id === room.id ? res.item : r)))
      void toastSuccess(t('admin.resetTokenSuccess', { name: room.name }))
      onMutated()
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    }
  }

  const handleDeleteRoom = async (room: RoomDTO) => {
    const ok = await confirmDialog({
      title: t('admin.deleteRoomConfirmTitle', { name: room.name }),
      content: t('admin.deleteRoomConfirmDesc'),
      okText: t('common.delete'),
      cancelText: t('common.cancel'),
      okType: 'danger',
    })
    if (!ok) return
    try {
      await deleteRoomApi(room.id)
      setRooms((prev) => prev.filter((r) => r.id !== room.id))
      void toastSuccess(t('admin.deleteRoomSuccess'))
      onMutated()
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    }
  }

  const handlePickImage = async () => {
    const res = await pickRoomImage()
    if (res.status === 'picked') {
      setEditingForm((prev) => (prev ? { ...prev, imageUrl: res.url } : prev))
    }
  }

  const handleAddTag = (tag: string) => {
    const clean = tag.trim().slice(0, 32)
    if (!clean) return
    setEditingForm((prev) => {
      if (!prev) return prev
      if (prev.tags.includes(clean)) return { ...prev, tagDraft: '' }
      return { ...prev, tags: [...prev.tags, clean], tagDraft: '' }
    })
  }

  const handleRemoveTag = (tag: string) => {
    setEditingForm((prev) =>
      prev ? { ...prev, tags: prev.tags.filter((x) => x !== tag) } : prev,
    )
  }

  const handleSaveRoom = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!editingForm) return
    const name = editingForm.name.trim()
    if (!name) return

    setSavingRoom(true)
    try {
      const payload = {
        name,
        floor: editingForm.floor.trim(),
        capacity: Math.max(1, Math.trunc(Number(editingForm.capacity) || 1)),
        tags: editingForm.tags,
        description: editingForm.description.trim(),
        imageUrl: editingForm.imageUrl.trim(),
        openStart: editingForm.openStart,
        openEnd: editingForm.openEnd,
        sortOrder: Math.trunc(Number(editingForm.sortOrder) || 0),
        enabled: editingForm.enabled,
      }
      if (editingForm.id !== null) {
        const res = await updateRoomApi(editingForm.id, payload)
        setRooms((prev) =>
          prev.map((r) => (r.id === res.item.id ? res.item : r)),
        )
      } else {
        const res = await createRoomApi(payload)
        setRooms((prev) => [...prev, res.item])
      }
      void toastSuccess(t('admin.roomSaved'))
      setEditingForm(null)
      onMutated()
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      setSavingRoom(false)
    }
  }

  const handleUpdateSettings = async (patch: Partial<GlobalSettings>) => {
    const optimistic = { ...settings, ...patch }
    setSettings(optimistic)
    setSavingSettings(true)
    try {
      const res = await patchSettings(patch)
      setSettings(res.settings)
      void toastSuccess(t('admin.rule.saved'))
      onMutated()
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
      void loadAll()
    } finally {
      setSavingSettings(false)
    }
  }

  const drawerTitle = editingForm
    ? editingForm.id !== null
      ? t('admin.editRoom')
      : t('admin.createRoom')
    : t('admin.title')

  return (
    <Drawer
      open={open}
      title={drawerTitle}
      onClose={() => {
        if (editingForm) {
          setEditingForm(null)
        } else {
          onClose()
        }
      }}
      headerExtra={
        !editingForm ? (
          <button
            type="button"
            onClick={openCreateForm}
            className="inline-flex h-8 items-center gap-1 rounded-lg bg-brand px-3 text-[12px] font-medium text-white mr-hover-primary transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('common.add')}
          </button>
        ) : null
      }
      footer={
        editingForm ? (
          <>
            <button
              type="button"
              onClick={() => setEditingForm(null)}
              className="h-10 flex-1 whitespace-nowrap rounded-[10px] bg-fill px-4 text-[13px] font-medium text-foreground mr-hover-fill md:h-9 md:flex-none md:rounded-lg"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={savingRoom || !editingForm.name.trim()}
              onClick={() => void handleSaveRoom()}
              className="h-10 flex-1 whitespace-nowrap rounded-[10px] bg-brand px-5 text-[13px] font-medium text-white mr-hover-primary disabled:opacity-45 md:h-9 md:flex-none md:rounded-lg"
            >
              {savingRoom ? t('common.saving') : t('common.save')}
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onClose}
            className="h-10 flex-1 whitespace-nowrap rounded-[10px] bg-brand px-5 text-[13px] font-medium text-white mr-hover-primary md:h-9 md:flex-none md:rounded-lg"
          >
            {t('common.done')}
          </button>
        )
      }
    >
      {editingForm ? (
        <form
          onSubmit={(e) => void handleSaveRoom(e)}
          className="flex flex-col gap-3.5"
        >
          <div>
            <label className="mb-1.5 block text-[12px] text-text-2">
              {t('admin.field.name')} *
            </label>
            <input
              type="text"
              required
              maxLength={100}
              value={editingForm.name}
              onChange={(e) =>
                setEditingForm((p) => (p ? { ...p, name: e.target.value } : p))
              }
              placeholder={t('admin.field.namePlaceholder')}
              className="mr-field-input"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1.5 block text-[12px] text-text-2">
                {t('admin.field.floor')}
              </label>
              <input
                type="text"
                maxLength={50}
                value={editingForm.floor}
                onChange={(e) =>
                  setEditingForm((p) =>
                    p ? { ...p, floor: e.target.value } : p,
                  )
                }
                placeholder={t('admin.field.floorPlaceholder')}
                className="mr-field-input"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] text-text-2">
                {t('admin.field.capacity')}
              </label>
              <input
                type="number"
                min={1}
                max={10000}
                value={editingForm.capacity}
                onChange={(e) =>
                  setEditingForm((p) =>
                    p ? { ...p, capacity: Number(e.target.value) } : p,
                  )
                }
                className="mr-field-input"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_110px]">
            <div className="min-w-0">
              <label className="mb-1.5 block text-[12px] text-text-2">
                {t('admin.field.openHours')}
              </label>
              <div className="flex min-w-0 items-center gap-1.5">
                <input
                  type="time"
                  value={editingForm.openStart}
                  onChange={(e) =>
                    setEditingForm((p) =>
                      p ? { ...p, openStart: e.target.value } : p,
                    )
                  }
                  className="mr-field-input tight min-w-0 flex-1"
                />
                <span className="shrink-0 text-text-3">–</span>
                <input
                  type="time"
                  value={editingForm.openEnd}
                  onChange={(e) =>
                    setEditingForm((p) =>
                      p ? { ...p, openEnd: e.target.value } : p,
                    )
                  }
                  className="mr-field-input tight min-w-0 flex-1"
                />
              </div>
            </div>
            <div className="min-w-0">
              <label className="mb-1.5 block text-[12px] text-text-2">
                {t('admin.field.sortOrder')}
              </label>
              <input
                type="number"
                value={editingForm.sortOrder}
                onChange={(e) =>
                  setEditingForm((p) =>
                    p ? { ...p, sortOrder: Number(e.target.value) } : p,
                  )
                }
                className="mr-field-input"
              />
            </div>
          </div>

          {/* 设备标签 */}
          <div>
            <label className="mb-1.5 block text-[12px] text-text-2">
              {t('admin.field.tags')}
            </label>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {DEFAULT_TAG_PRESET_KEYS.map((key) => {
                const label = t(key)
                const on = editingForm.tags.includes(label)
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() =>
                      on ? handleRemoveTag(label) : handleAddTag(label)
                    }
                    className={`h-7 rounded-lg px-2.5 text-[12px] transition-colors ${
                      on
                        ? 'bg-primary-soft font-medium text-primary-text'
                        : 'bg-block text-text-2 mr-hover-fill'
                    }`}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
            {editingForm.tags.length > 0 ? (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {editingForm.tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex h-7 items-center gap-1 rounded-full bg-primary-soft px-2.5 text-[12px] text-primary-text"
                  >
                    {tag}
                    <button
                      type="button"
                      onClick={() => handleRemoveTag(tag)}
                      className="rounded-full p-0.5 hover:bg-fill"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={32}
                value={editingForm.tagDraft}
                onChange={(e) =>
                  setEditingForm((p) =>
                    p ? { ...p, tagDraft: e.target.value } : p,
                  )
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleAddTag(editingForm.tagDraft)
                  }
                }}
                placeholder={t('admin.field.tagPlaceholder')}
                className="mr-field-input compact-flex"
              />
              <button
                type="button"
                onClick={() => handleAddTag(editingForm.tagDraft)}
                className="h-9 shrink-0 rounded-lg bg-fill px-3 text-[12px] font-medium text-foreground mr-hover-fill"
              >
                {t('common.add')}
              </button>
            </div>
          </div>

          {/* 实景图（支持 DooTask selectImage 或 URL） */}
          <div>
            <label className="mb-1.5 block text-[12px] text-text-2">
              {t('admin.field.image')}
            </label>
            {editingForm.imageUrl ? (
              <div className="mb-2 flex items-center gap-3 rounded-xl bg-block p-2.5">
                <img
                  src={editingForm.imageUrl}
                  alt={editingForm.name}
                  className="h-14 w-24 rounded-lg object-cover"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] text-text-2">
                    {editingForm.imageUrl}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setEditingForm((p) => (p ? { ...p, imageUrl: '' } : p))
                    }
                    className="mt-1 text-[12px] text-danger-text hover:underline"
                  >
                    {t('admin.field.removeImage')}
                  </button>
                </div>
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handlePickImage()}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-fill px-3 text-[12px] font-medium text-foreground mr-hover-fill"
              >
                <ImagePlus className="h-4 w-4" />
                {t('admin.field.selectImage')}
              </button>
              <input
                type="url"
                maxLength={500}
                value={editingForm.imageUrl}
                onChange={(e) =>
                  setEditingForm((p) =>
                    p ? { ...p, imageUrl: e.target.value } : p,
                  )
                }
                placeholder={t('admin.field.imageUrlPlaceholder')}
                className="mr-field-input compact-flex"
              />
            </div>
          </div>

          {/* 简介 */}
          <div>
            <label className="mb-1.5 block text-[12px] text-text-2">
              {t('admin.field.description')}
            </label>
            <textarea
              maxLength={500}
              value={editingForm.description}
              onChange={(e) =>
                setEditingForm((p) =>
                  p ? { ...p, description: e.target.value } : p,
                )
              }
              placeholder={t('admin.field.descPlaceholder')}
              className="mr-field-textarea"
            />
          </div>

          <div className="flex items-center justify-between rounded-xl bg-block px-3.5 py-3">
            <span className="text-[13px] font-medium text-foreground">
              {t('admin.field.enabled')}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={editingForm.enabled}
              onClick={() =>
                setEditingForm((p) => (p ? { ...p, enabled: !p.enabled } : p))
              }
              className="mr-switch"
            />
          </div>
        </form>
      ) : (
        <div className="flex flex-col">
          {/* 房间列表 */}
          <div className="mb-2 text-[12px] font-medium text-text-3">
            {t('admin.roomsSection')}
          </div>

          {loading && rooms.length === 0 ? (
            <div className="flex flex-col gap-2.5">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-16 rounded-2xl bg-block animate-bone"
                />
              ))}
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {rooms.map((room) => {
                const tabletOpen = expandedTabletRoomId === room.id
                return (
                  <div
                    key={room.id}
                    className="rounded-2xl bg-block px-4 py-3.5"
                  >
                    <div className="flex items-center justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              room.enabled ? 'bg-brand' : 'bg-text-4'
                            }`}
                          />
                          <span className="truncate font-semibold text-foreground">
                            {room.name}
                          </span>
                          <span className="shrink-0 text-[12px] text-text-3">
                            · {t('common.people', { n: room.capacity })}
                            {room.floor ? ` · ${room.floor}` : ''}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[12px] text-text-3">
                          {room.openStart}–{room.openEnd}
                          {room.tags.length > 0
                            ? ` · ${room.tags.join(' / ')}`
                            : ''}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTabletRoomId(tabletOpen ? null : room.id)
                          }
                          className={`h-7 rounded-lg px-2.5 text-[12px] font-medium transition-colors ${
                            tabletOpen
                              ? 'bg-primary-soft text-primary-text'
                              : 'bg-fill text-foreground mr-hover-fill'
                          }`}
                        >
                          {t('admin.displayLink')}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditForm(room)}
                          aria-label={t('common.edit')}
                          className="flex h-7 w-7 items-center justify-center rounded-lg bg-fill text-text-2 mr-hover-fill hover:text-foreground"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteRoom(room)}
                          aria-label={t('common.delete')}
                          className="flex h-7 w-7 items-center justify-center rounded-lg bg-fill text-text-2 hover:bg-danger-soft hover:text-danger-text"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-label={room.name}
                          aria-checked={room.enabled}
                          onClick={() => void handleToggleRoom(room)}
                          className="mr-switch ml-0.5"
                        />
                      </div>
                    </div>

                    {tabletOpen && room.displayToken ? (
                      <div className="mt-3 flex flex-col gap-2 rounded-xl bg-canvas p-3">
                        <div className="truncate font-mono text-[11px] text-text-3">
                          {buildDisplayUrl(room.displayToken)}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCopyDisplayUrl(room)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary-soft px-2.5 text-[12px] font-medium text-primary-text"
                          >
                            <Copy className="h-3 w-3" />
                            {t('admin.copyDisplayUrl')}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenDisplayUrl(room)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-fill px-2.5 text-[12px] font-medium text-foreground mr-hover-fill"
                          >
                            <ExternalLink className="h-3 w-3" />
                            {t('admin.openDisplayUrl')}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleResetDisplayToken(room)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-fill px-2.5 text-[12px] font-medium text-text-2 hover:bg-warning-soft hover:text-warning-text"
                          >
                            <RefreshCw className="h-3 w-3" />
                            {t('admin.resetDisplayToken')}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}

          {/* 全局规则 */}
          <div className="mt-5 mb-2 text-[12px] font-medium text-text-3">
            {t('admin.rulesSection')}
          </div>
          <div className="flex flex-col gap-4 rounded-2xl bg-block p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[13px] font-medium text-foreground">
                  {t('admin.rule.autoRelease')}
                </div>
                <div className="mt-0.5 text-[12px] text-text-3">
                  {t('admin.rule.autoReleaseDesc')}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-label={t('admin.rule.autoRelease')}
                disabled={savingSettings}
                aria-checked={settings.autoReleaseEnabled}
                onClick={() =>
                  void handleUpdateSettings({
                    autoReleaseEnabled: !settings.autoReleaseEnabled,
                  })
                }
                className="mr-switch"
              />
            </div>

            {settings.autoReleaseEnabled ? (
              <div className="flex items-center justify-between gap-3 rounded-xl bg-canvas px-3 py-2.5">
                <span className="min-w-0 flex-1 text-[12px] text-text-2">
                  {t('admin.rule.autoReleaseMinutes')}
                </span>
                <select
                  disabled={savingSettings}
                  value={settings.autoReleaseMinutes}
                  onChange={(e) =>
                    void handleUpdateSettings({
                      autoReleaseMinutes: Number(e.target.value),
                    })
                  }
                  className="mr-field-input compact"
                >
                  {[5, 10, 15, 20, 30, 45, 60].map((m) => (
                    <option key={m} value={m}>
                      {t('common.minutes', { n: m })}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-foreground">
                  {t('admin.rule.maxDuration')}
                </div>
                <div className="mt-0.5 text-[12px] text-text-3">
                  {t('admin.rule.maxDurationDesc')}
                </div>
              </div>
              <select
                disabled={savingSettings}
                value={settings.maxDurationMinutes}
                onChange={(e) =>
                  void handleUpdateSettings({
                    maxDurationMinutes: Number(e.target.value),
                  })
                }
                className="mr-field-input compact"
              >
                {[60, 120, 180, 240, 360, 480].map((m) => (
                  <option key={m} value={m}>
                    {m % 60 === 0
                      ? t(m === 60 ? 'common.hours' : 'common.hoursPlural', {
                          n: m / 60,
                        })
                      : t('common.minutes', { n: m })}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-foreground">
                  {t('admin.rule.maxAdvanceDays')}
                </div>
                <div className="mt-0.5 text-[12px] text-text-3">
                  {t('admin.rule.maxAdvanceDaysDesc')}
                </div>
              </div>
              <select
                disabled={savingSettings}
                value={settings.maxAdvanceDays}
                onChange={(e) =>
                  void handleUpdateSettings({
                    maxAdvanceDays: Number(e.target.value),
                  })
                }
                className="mr-field-input compact"
              >
                {[7, 14, 30, 60, 90, 180].map((d) => (
                  <option key={d} value={d}>
                    {t('common.days', { n: d })}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}
    </Drawer>
  )
}
