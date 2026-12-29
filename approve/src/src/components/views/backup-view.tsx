import { useEffect, useRef, useState } from 'react'
import { Database, Upload } from 'lucide-react'
import { api, ApiError, downloadFile } from '#/lib/api'
import { confirmAction, toastSuccess, useDooTask } from '#/lib/dootask'
import { Button } from '#/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table'
import {
  EmptyState,
  ErrorBar,
  TableSkeleton,
  formatTime,
} from '#/components/ui/misc'
import {
  CardList,
  CardListSkeleton,
  CardMenu,
  CardMetaRow,
  CardTitleRow,
  ListCard,
} from '#/components/ui/list-card'
import { DropdownMenuItem } from '#/components/ui/dropdown-menu'
import { AdminTabs } from '#/components/admin-tabs'
import { useT } from '#/lib/i18n/context'

interface BackupEntry {
  name: string
  size: number
  createdAt: string
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

const TABLE_CLASS = 'table-fixed min-w-[640px]'
const COL_CLASS = {
  createdAt: 'w-40',
  size: 'w-24',
  actions: 'w-52 text-right',
}

export function BackupView() {
  const t = useT()
  const { status: dtStatus } = useDooTask()
  const [items, setItems] = useState<Array<BackupEntry>>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [maxUploadBytes, setMaxUploadBytes] = useState<number | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const load = () => {
    api<{ items: Array<BackupEntry>; maxUploadBytes: number }>('/admin/backups')
      .then((r) => {
        setItems(r.items)
        setMaxUploadBytes(r.maxUploadBytes)
      })
      .catch((e) =>
        setError(e instanceof ApiError ? e.message : t('backup.loadFailed')),
      )
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    if (dtStatus === 'ready') load()
    else if (dtStatus !== 'loading') setLoading(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dtStatus])

  const doBackup = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await api('/admin/backups', { method: 'POST' })
      void toastSuccess(t('backup.now'))
      load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('backup.backupFailed'))
    } finally {
      setBusy(false)
    }
  }

  const doUpload = async (file: File) => {
    if (busy) return
    setError(null)
    setNotice(null)
    if (!/\.(zip|db)$/i.test(file.name) || !file.size) {
      setError(t('backup.invalidFile'))
      return
    }
    if (maxUploadBytes !== null && file.size > maxUploadBytes) {
      setError(t('backup.uploadTooLarge'))
      return
    }
    setBusy(true)
    setUploading(true)
    try {
      const result = await api<BackupEntry>(
        `/admin/backups?name=${encodeURIComponent(file.name)}`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream' },
          body: file,
        },
      )
      setNotice(t('backup.uploaded', { name: result.name }))
      load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('backup.operationFailed'))
    } finally {
      setBusy(false)
      setUploading(false)
    }
  }

  const doDownload = async (name: string) => {
    try {
      await downloadFile(`/admin/backups/${encodeURIComponent(name)}`)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('backup.downloadFailed'))
    }
  }

  const doRestore = async (name: string) => {
    if (
      !(await confirmAction(
        t('backup.restore.confirm', { name }),
        t('backup.restore.confirmTitle'),
      ))
    )
      return
    setBusy(true)
    setError(null)
    try {
      setNotice(null)
      const result = await api<{ safetyBackup: string }>(
        `/admin/backups/${name}`,
        { method: 'POST' },
      )
      setNotice(t('backup.restored', { name: result.safetyBackup }))
      load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('backup.restoreFailed'))
    } finally {
      setBusy(false)
    }
  }

  const doDelete = async (name: string) => {
    if (
      !(await confirmAction(
        t('backup.delete.confirm', { name }),
        t('backup.delete.confirmTitle'),
      ))
    )
      return
    setBusy(true)
    setError(null)
    try {
      await api(`/admin/backups/${name}`, { method: 'DELETE' })
      void toastSuccess(t('common.delete'))
      load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('backup.deleteFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <AdminTabs />

      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-60 text-sm text-text-3">
          {t('backup.desc')}
        </p>
        <div className="flex shrink-0 gap-2">
          <input
            ref={fileInput}
            type="file"
            accept=".zip,.db"
            className="hidden"
            aria-label={t('backup.upload')}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void doUpload(file)
            }}
          />
          <Button
            variant="outline"
            onClick={() => fileInput.current?.click()}
            disabled={busy || maxUploadBytes === null}
          >
            <Upload className="size-4" />
            {t(uploading ? 'backup.uploading' : 'backup.upload')}
          </Button>
          <Button onClick={doBackup} disabled={busy}>
            <Database className="size-4" />
            {t('backup.now')}
          </Button>
        </div>
      </div>

      {error ? <ErrorBar message={error} /> : null}
      {notice ? (
        <div
          role="status"
          className="mb-4 rounded-xl bg-primary-soft px-4 py-2.5 break-all text-sm text-primary-text"
        >
          {notice}
        </div>
      ) : null}

      {loading ? (
        <>
          <div className="max-md:hidden">
            <TableSkeleton
              rows={4}
              className={TABLE_CLASS}
              columns={[
                { label: t('backup.col.name'), bone: 'w-56' },
                {
                  label: t('backup.col.createdAt'),
                  className: COL_CLASS.createdAt,
                  bone: 'h-3 w-28',
                },
                {
                  label: t('backup.col.size'),
                  className: COL_CLASS.size,
                  bone: 'h-3 w-14',
                },
                { className: COL_CLASS.actions, bone: 'ml-auto h-7 w-36' },
              ]}
            />
          </div>
          <CardListSkeleton rows={4} />
        </>
      ) : items.length === 0 ? (
        <EmptyState
          title={t('backup.empty.title')}
          hint={t('backup.empty.hint')}
        />
      ) : (
        <>
          <div className="max-md:hidden">
            <Table className={TABLE_CLASS}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('backup.col.name')}</TableHead>
                  <TableHead className={COL_CLASS.createdAt}>
                    {t('backup.col.createdAt')}
                  </TableHead>
                  <TableHead className={COL_CLASS.size}>
                    {t('backup.col.size')}
                  </TableHead>
                  <TableHead className={COL_CLASS.actions} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((b) => (
                  <TableRow key={b.name}>
                    <TableCell className="truncate font-mono font-medium">
                      {b.name}
                    </TableCell>
                    <TableCell className="text-xs text-text-3 tabular-nums">
                      {formatTime(b.createdAt)}
                    </TableCell>
                    <TableCell className="text-xs text-text-3 tabular-nums">
                      {formatBytes(b.size)}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <div className="inline-flex gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => doDownload(b.name)}
                          disabled={busy}
                        >
                          {t('backup.download')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => doRestore(b.name)}
                          disabled={busy}
                        >
                          {t('backup.restore')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-danger-text hover:bg-danger-soft hover:text-danger-text"
                          onClick={() => doDelete(b.name)}
                          disabled={busy}
                        >
                          {t('common.delete')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <CardList>
            {items.map((b) => (
              <ListCard key={b.name}>
                <CardTitleRow>
                  <span className="min-w-0 flex-1 truncate font-mono text-sm font-medium">
                    {b.name}
                  </span>
                  <CardMenu>
                    <DropdownMenuItem
                      disabled={busy}
                      onSelect={() => doDownload(b.name)}
                    >
                      {t('backup.download')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={busy}
                      onSelect={() => doRestore(b.name)}
                    >
                      {t('backup.restore')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={busy}
                      onSelect={() => doDelete(b.name)}
                    >
                      {t('common.delete')}
                    </DropdownMenuItem>
                  </CardMenu>
                </CardTitleRow>
                <CardMetaRow>
                  <span className="tabular-nums">{formatBytes(b.size)}</span>
                  <span className="tabular-nums">
                    {formatTime(b.createdAt)}
                  </span>
                </CardMetaRow>
              </ListCard>
            ))}
          </CardList>
        </>
      )}
    </div>
  )
}
