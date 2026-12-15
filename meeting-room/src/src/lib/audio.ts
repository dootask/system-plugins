import { execFile } from 'node:child_process'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { promisify } from 'node:util'
import { dataDir } from '#/lib/db'
import type { ArtifactMeta } from '#/lib/types'

const execFileAsync = promisify(execFile)

export const MAX_AUDIO_UPLOAD_BYTES = 200 * 1024 * 1024 // 200 MB
export const TRANSCRIBE_SPLIT_BYTES = 18 * 1024 * 1024 // 18 MB
export const TRANSCRIBE_SPLIT_DURATION_SEC = 480 // 8 分钟

export const ALLOWED_AUDIO_EXTENSIONS = new Set([
  'mp3',
  'm4a',
  'wav',
  'webm',
  'ogg',
  'flac',
  'mp4',
  'mpeg',
  'mpga',
  'aac',
  'amr',
  'opus',
])

const EXT_TO_MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  mp4: 'audio/mp4',
  mpeg: 'audio/mpeg',
  mpga: 'audio/mpeg',
  aac: 'audio/aac',
  amr: 'audio/amr',
  opus: 'audio/opus',
}

const MIME_TO_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'video/mp4': 'mp4',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/webm': 'webm',
  'video/webm': 'webm',
  'audio/ogg': 'ogg',
  'application/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/aac': 'aac',
  'audio/x-aac': 'aac',
  'audio/amr': 'amr',
  'audio/opus': 'opus',
}

interface FfmpegProbeState {
  cached: boolean | null
  override: boolean | null
}

const FFMPEG_STATE_KEY = Symbol.for('meeting-room.ffmpeg-state')

function ffmpegState(): FfmpegProbeState {
  const g = globalThis as unknown as Record<symbol, FfmpegProbeState | undefined>
  return (g[FFMPEG_STATE_KEY] ??= { cached: null, override: null })
}

/** 测试钩子：强制模拟容器有/无 ffmpeg，传 null 恢复真实探测。 */
export function setFfmpegAvailableForTesting(value: boolean | null): void {
  const s = ffmpegState()
  s.override = value
  if (value === null) s.cached = null
}

export async function isFfmpegAvailable(): Promise<boolean> {
  const s = ffmpegState()
  if (s.override !== null) return s.override
  if (s.cached !== null) return s.cached
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 })
    s.cached = true
  } catch {
    s.cached = false
  }
  return s.cached
}

export function recordingsRootDir(): string {
  return resolve(dataDir(), 'recordings')
}

export function bookingRecordingsDir(bookingId: number): string {
  return resolve(recordingsRootDir(), String(bookingId))
}

export function artifactRecordingDir(
  bookingId: number,
  artifactId: number,
): string {
  return resolve(bookingRecordingsDir(bookingId), String(artifactId))
}

export function ensureArtifactRecordingDir(
  bookingId: number,
  artifactId: number,
): string {
  const dir = artifactRecordingDir(bookingId, artifactId)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function chunkFilename(seq: number): string {
  return `chunk_${String(seq).padStart(4, '0')}.webm`
}

/**
 * 解析并校验音频后缀：
 * - 若文件名带后缀，必须命中允许白名单，否则返回 null（不接受伪装后缀）
 * - 若文件名无后缀，则按 MIME 类型反推
 */
export function resolveAudioExtension(
  filename?: string,
  mimeType?: string,
): string | null {
  const rawName = (filename ?? '').trim()
  const extFromName = extname(rawName).replace(/^\./, '').toLowerCase()
  if (extFromName) {
    return ALLOWED_AUDIO_EXTENSIONS.has(extFromName) ? extFromName : null
  }
  const normalizedMime = (mimeType ?? '').split(';')[0].trim().toLowerCase()
  const mapped = MIME_TO_EXT[normalizedMime]
  if (mapped && ALLOWED_AUDIO_EXTENSIONS.has(mapped)) {
    return mapped
  }
  return null
}

export function mimeTypeForExtension(
  ext: string,
  fallback = 'application/octet-stream',
): string {
  const clean = ext.replace(/^\./, '').toLowerCase()
  return EXT_TO_MIME[clean] ?? fallback
}

export function buildRecordingAudioUrl(
  bookingId: number,
  artifactId: number,
): string {
  return `/apps/meeting-room/api/bookings/${bookingId}/recordings/${artifactId}/audio`
}

export async function saveChunkFile(
  bookingId: number,
  artifactId: number,
  seq: number,
  buffer: Buffer,
): Promise<{ filename: string; filePath: string; size: number }> {
  const dir = ensureArtifactRecordingDir(bookingId, artifactId)
  const filename = chunkFilename(seq)
  const filePath = resolve(dir, filename)
  await writeFile(filePath, buffer)
  return { filename, filePath, size: buffer.byteLength }
}

export async function saveUploadedAudioFile(
  bookingId: number,
  artifactId: number,
  ext: string,
  buffer: Buffer,
): Promise<{ filename: string; filePath: string; size: number }> {
  const dir = ensureArtifactRecordingDir(bookingId, artifactId)
  const filename = `audio.${ext}`
  const filePath = resolve(dir, filename)
  await writeFile(filePath, buffer)
  return { filename, filePath, size: buffer.byteLength }
}

export function listChunkFiles(
  bookingId: number,
  artifactId: number,
): Array<string> {
  const dir = artifactRecordingDir(bookingId, artifactId)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => /^chunk_\d+\.[a-z0-9]+$/i.test(f))
    .sort((a, b) => a.localeCompare(b))
}

export function sumFilesSize(dir: string, filenames: Array<string>): number {
  let total = 0
  for (const name of filenames) {
    const p = resolve(dir, name)
    if (existsSync(p)) {
      try {
        total += statSync(p).size
      } catch {
        /* ignore */
      }
    }
  }
  return total
}

/** 探测音频时长（秒，向上/四舍五入取整）；无 ffprobe 或失败时返回 0。 */
export async function probeAudioDurationSec(filePath: string): Promise<number> {
  if (!existsSync(filePath)) return 0
  if (ffmpegState().override === false) return 0
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeout: 10_000 },
    )
    const sec = Number.parseFloat(stdout.trim())
    if (Number.isFinite(sec) && sec > 0) {
      return Math.round(sec)
    }
  } catch {
    /* ignore */
  }
  return 0
}

/**
 * 合并多个浏览器录音分片为 merged.webm：
 * 1. 先尝试 ffmpeg concat demuxer（独立容器分片）
 * 2. 若失败，回退为按序号字节拼接 + ffmpeg remux（适配 MediaRecorder timeslice 连续流）
 * 3. 若无 ffmpeg 或均失败，优雅回退保留分片列表（merged: false），后续可逐片转写
 */
export async function mergeRecordingChunks(
  bookingId: number,
  artifactId: number,
  chunkFilenames: Array<string>,
): Promise<{
  merged: boolean
  filename?: string
  fileSize: number
}> {
  const dir = artifactRecordingDir(bookingId, artifactId)
  const existingChunks = chunkFilenames.filter((name) =>
    existsSync(resolve(dir, name)),
  )

  if (existingChunks.length === 0) {
    return { merged: false, fileSize: 0 }
  }
  if (existingChunks.length === 1) {
    const single = existingChunks[0]
    return {
      merged: false,
      filename: single,
      fileSize: sumFilesSize(dir, [single]),
    }
  }

  const totalChunkBytes = sumFilesSize(dir, existingChunks)
  if (!(await isFfmpegAvailable())) {
    return { merged: false, fileSize: totalChunkBytes }
  }

  const mergedPath = resolve(dir, 'merged.webm')
  const concatListPath = resolve(dir, '_concat_list.txt')
  const rawConcatPath = resolve(dir, '_raw_concat.webm')

  const cleanupTemp = async () => {
    for (const p of [concatListPath, rawConcatPath]) {
      try {
        await unlink(p)
      } catch {
        /* ignore */
      }
    }
  }

  // 方案一：ffmpeg concat demuxer
  try {
    const listContent = existingChunks
      .map((name) => `file '${name.replace(/'/g, "'\\''")}'`)
      .join('\n')
    await writeFile(concatListPath, listContent, 'utf8')
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatListPath,
        '-c',
        'copy',
        mergedPath,
      ],
      { cwd: dir, timeout: 120_000 },
    )
    if (existsSync(mergedPath) && statSync(mergedPath).size > 0) {
      await cleanupTemp()
      return {
        merged: true,
        filename: 'merged.webm',
        fileSize: statSync(mergedPath).size,
      }
    }
  } catch {
    try {
      await unlink(mergedPath)
    } catch {
      /* ignore */
    }
  }

  // 方案二：字节拼接 + ffmpeg remux（适配 MediaRecorder 连续 WebM 分片）
  try {
    const bufs: Array<Buffer> = []
    for (const name of existingChunks) {
      bufs.push(await readFile(resolve(dir, name)))
    }
    await writeFile(rawConcatPath, Buffer.concat(bufs))
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', rawConcatPath, '-c', 'copy', mergedPath],
      { cwd: dir, timeout: 120_000 },
    )
    if (existsSync(mergedPath) && statSync(mergedPath).size > 0) {
      await cleanupTemp()
      return {
        merged: true,
        filename: 'merged.webm',
        fileSize: statSync(mergedPath).size,
      }
    }
  } catch {
    try {
      await unlink(mergedPath)
    } catch {
      /* ignore */
    }
  }

  await cleanupTemp()
  return { merged: false, fileSize: totalChunkBytes }
}

export interface SplitAudioSegment {
  filePath: string
  filename: string
  mimeType: string
}

/**
 * 将长音频按指定时长（默认 480s = 8 分钟）切为临时 mp3/ogg 片段（确保每片 < 20MB）。
 * 调用方在转写完成后应清理 workDir。
 */
export async function splitAudioForTranscription(
  inputPath: string,
  workDir: string,
  segmentDurationSec: number = TRANSCRIBE_SPLIT_DURATION_SEC,
): Promise<Array<SplitAudioSegment>> {
  rmSync(workDir, { recursive: true, force: true })
  mkdirSync(workDir, { recursive: true })

  const profiles: Array<{
    ext: string
    mime: string
    args: Array<string>
  }> = [
    {
      ext: 'mp3',
      mime: 'audio/mpeg',
      args: [
        '-vn',
        '-f',
        'segment',
        '-segment_time',
        String(segmentDurationSec),
        '-reset_timestamps',
        '1',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '64k',
        '-ac',
        '1',
        '-ar',
        '16000',
      ],
    },
    {
      ext: 'ogg',
      mime: 'audio/ogg',
      args: [
        '-vn',
        '-f',
        'segment',
        '-segment_time',
        String(segmentDurationSec),
        '-reset_timestamps',
        '1',
        '-c:a',
        'libopus',
        '-b:a',
        '48k',
        '-ac',
        '1',
      ],
    },
    {
      ext: 'm4a',
      mime: 'audio/mp4',
      args: [
        '-vn',
        '-f',
        'segment',
        '-segment_time',
        String(segmentDurationSec),
        '-reset_timestamps',
        '1',
        '-c:a',
        'aac',
        '-b:a',
        '64k',
        '-ac',
        '1',
      ],
    },
  ]

  let lastErr: unknown = null
  for (const profile of profiles) {
    try {
      const pattern = resolve(workDir, `seg_%04d.${profile.ext}`)
      await execFileAsync(
        'ffmpeg',
        ['-y', '-i', inputPath, ...profile.args, pattern],
        { timeout: 300_000 },
      )
      const files = readdirSync(workDir)
        .filter(
          (f) => f.startsWith('seg_') && f.endsWith(`.${profile.ext}`),
        )
        .sort((a, b) => a.localeCompare(b))
      if (files.length > 0) {
        return files.map((filename) => ({
          filePath: resolve(workDir, filename),
          filename,
          mimeType: profile.mime,
        }))
      }
    } catch (err) {
      lastErr = err
      rmSync(workDir, { recursive: true, force: true })
      mkdirSync(workDir, { recursive: true })
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error('长音频切片失败，请稍后重试')
}

export function resolvePlayableAudioFile(
  bookingId: number,
  artifactId: number,
  meta: ArtifactMeta,
  storedMimeType?: string,
): { filePath: string; filename: string; size: number; mimeType: string } | null {
  const dir = artifactRecordingDir(bookingId, artifactId)
  if (!existsSync(dir)) return null

  const candidates: Array<string> = []
  if (typeof meta.filename === 'string' && meta.filename) {
    candidates.push(meta.filename)
  }
  candidates.push('merged.webm')
  if (Array.isArray(meta.chunks)) {
    for (const c of meta.chunks) {
      if (typeof c === 'string' && c) candidates.push(c)
    }
  }

  const checked = new Set<string>()
  for (const name of candidates) {
    if (checked.has(name)) continue
    checked.add(name)
    // 防止路径穿越
    if (name.includes('/') || name.includes('\\') || name.includes('..')) {
      continue
    }
    const p = resolve(dir, name)
    if (existsSync(p)) {
      const st = statSync(p)
      if (st.isFile()) {
        const ext = extname(name).replace(/^\./, '').toLowerCase()
        return {
          filePath: p,
          filename: name,
          size: st.size,
          mimeType:
            storedMimeType && storedMimeType.trim()
              ? storedMimeType.trim()
              : mimeTypeForExtension(ext),
        }
      }
    }
  }

  // 兜底扫目录中的 audio.* 或 chunk_*
  const fallback = readdirSync(dir)
    .filter((f) => /^(audio|chunk_\d+)\.[a-z0-9]+$/i.test(f))
    .sort((a, b) => a.localeCompare(b))[0]
  if (fallback) {
    const p = resolve(dir, fallback)
    const st = statSync(p)
    if (st.isFile()) {
      const ext = extname(fallback).replace(/^\./, '').toLowerCase()
      return {
        filePath: p,
        filename: fallback,
        size: st.size,
        mimeType:
          storedMimeType && storedMimeType.trim()
            ? storedMimeType.trim()
            : mimeTypeForExtension(ext),
      }
    }
  }

  return null
}

/** 构造支持 HTTP Range 206 流式拖动播放的音频响应。 */
export function buildAudioStreamResponse(
  filePath: string,
  mimeType: string,
  rangeHeader: string | null,
): Response {
  const st = statSync(filePath)
  const totalSize = st.size
  const safeMime = mimeType || 'application/octet-stream'

  const baseHeaders: Record<string, string> = {
    'content-type': safeMime,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=3600',
  }

  if (totalSize === 0) {
    return new Response(new Uint8Array(0), {
      status: 200,
      headers: { ...baseHeaders, 'content-length': '0' },
    })
  }

  if (!rangeHeader) {
    const stream = nodeFileToWebStream(filePath, 0, totalSize - 1)
    return new Response(stream, {
      status: 200,
      headers: {
        ...baseHeaders,
        'content-length': String(totalSize),
      },
    })
  }

  const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!m) {
    return new Response(null, {
      status: 416,
      headers: {
        'content-range': `bytes */${totalSize}`,
      },
    })
  }

  const startStr = m[1]
  const endStr = m[2]
  let start: number
  let end: number

  if (startStr === '' && endStr !== '') {
    // 后缀范围 bytes=-500
    const suffixLen = Number.parseInt(endStr, 10)
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
      return new Response(null, {
        status: 416,
        headers: { 'content-range': `bytes */${totalSize}` },
      })
    }
    start = Math.max(0, totalSize - suffixLen)
    end = totalSize - 1
  } else if (startStr !== '') {
    start = Number.parseInt(startStr, 10)
    end =
      endStr !== ''
        ? Math.min(Number.parseInt(endStr, 10), totalSize - 1)
        : totalSize - 1
  } else {
    return new Response(null, {
      status: 416,
      headers: { 'content-range': `bytes */${totalSize}` },
    })
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return new Response(null, {
      status: 416,
      headers: { 'content-range': `bytes */${totalSize}` },
    })
  }

  const chunkLength = end - start + 1
  const stream = nodeFileToWebStream(filePath, start, end)
  return new Response(stream, {
    status: 206,
    headers: {
      ...baseHeaders,
      'content-range': `bytes ${start}-${end}/${totalSize}`,
      'content-length': String(chunkLength),
    },
  })
}

function nodeFileToWebStream(
  filePath: string,
  start: number,
  end: number,
): ReadableStream<Uint8Array> {
  let fsStream: ReturnType<typeof createReadStream> | null = null
  return new ReadableStream<Uint8Array>({
    start(controller) {
      fsStream = createReadStream(filePath, { start, end })
      fsStream.on('data', (chunk) => {
        const buf =
          typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk)
        controller.enqueue(new Uint8Array(buf))
      })
      fsStream.on('end', () => {
        controller.close()
      })
      fsStream.on('error', (err) => {
        controller.error(err)
      })
    },
    cancel() {
      fsStream?.destroy()
    },
  })
}

export function deleteRecordingFiles(
  bookingId: number,
  artifactId: number,
): void {
  const dir = artifactRecordingDir(bookingId, artifactId)
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true })
  }
  const bookingDir = bookingRecordingsDir(bookingId)
  if (existsSync(bookingDir)) {
    try {
      if (readdirSync(bookingDir).length === 0) {
        rmSync(bookingDir, { recursive: true, force: true })
      }
    } catch {
      /* ignore */
    }
  }
}

export function deleteBookingRecordingFiles(bookingId: number): void {
  const bookingDir = bookingRecordingsDir(bookingId)
  if (existsSync(bookingDir)) {
    rmSync(bookingDir, { recursive: true, force: true })
  }
}
