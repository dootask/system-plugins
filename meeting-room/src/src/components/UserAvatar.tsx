import { useEffect, useState } from 'react'
import { getAvatarColor, getInitials } from '#/lib/client-time'
import {
  fetchUserAvatar,
  getCachedUserAvatar,
  normalizeClientAvatar,
} from '#/lib/dootask'

interface UserAvatarProps {
  userid: number
  nickname: string
  avatar?: string
  /** 像素尺寸，默认 22 */
  size?: number
  className?: string
}

/**
 * DooTask 用户头像组件：
 * - 优先使用显式传入的 avatar；
 * - 未传入时自动查客户端缓存并通过 @dootask/tools `fetchUsers()` 异步拉取真实头像；
 * - 无头像或加载失败时优雅回退为首字母彩色圆点。
 */
export function UserAvatar({
  userid,
  nickname,
  avatar,
  size = 22,
  className = '',
}: UserAvatarProps) {
  const normalizedProp = normalizeClientAvatar(avatar)
  const [resolvedUrl, setResolvedUrl] = useState<string | undefined>(
    () => normalizedProp ?? getCachedUserAvatar(userid),
  )
  const [broken, setBroken] = useState(false)

  useEffect(() => {
    setBroken(false)
    if (normalizedProp) {
      setResolvedUrl(normalizedProp)
      return
    }
    const cached = getCachedUserAvatar(userid)
    if (cached !== undefined) {
      setResolvedUrl(cached || undefined)
      return
    }
    if (!userid || userid <= 0) {
      setResolvedUrl(undefined)
      return
    }
    let cancelled = false
    void fetchUserAvatar(userid).then((url) => {
      if (!cancelled && url) {
        setResolvedUrl(url)
      }
    })
    return () => {
      cancelled = true
    }
  }, [userid, normalizedProp])

  const dimStyle = {
    width: `${size}px`,
    height: `${size}px`,
  }

  if (resolvedUrl && !broken) {
    return (
      <img
        src={resolvedUrl}
        alt={nickname}
        loading="lazy"
        onError={() => setBroken(true)}
        style={dimStyle}
        className={`shrink-0 rounded-full bg-fill object-cover ${className}`}
      />
    )
  }

  return (
    <span
      style={{
        ...dimStyle,
        backgroundColor: getAvatarColor(userid),
        fontSize: size <= 20 ? '10px' : '11px',
      }}
      className={`flex shrink-0 items-center justify-center rounded-full font-semibold text-white ${className}`}
    >
      {getInitials(nickname)}
    </span>
  )
}
