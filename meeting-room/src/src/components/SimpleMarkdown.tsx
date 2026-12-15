import { Fragment } from 'react'
import type { ReactNode } from 'react'

type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'ul'; items: Array<string> }
  | { type: 'ol'; items: Array<{ marker: string; text: string }> }
  | { type: 'paragraph'; lines: Array<string> }

const HEADING_RE = /^(#{1,4})\s+(.+)$/
const UL_RE = /^[-*•]\s+(.+)$/
const OL_RE = /^(\d+)\.\s+(.+)$/
const INLINE_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+?\*\*)/g

function renderInline(text: string, keyPrefix: string): Array<ReactNode> {
  const nodes: Array<ReactNode> = []
  let lastIndex = 0
  let tokenIdx = 0

  INLINE_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null = INLINE_TOKEN_RE.exec(text)

  while (match !== null) {
    const start = match.index
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start))
    }

    const token = match[0]
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${tokenIdx++}`}
          className="rounded bg-fill px-1 py-0.5 font-mono text-[12px] break-all text-foreground"
        >
          {token.slice(1, -1)}
        </code>,
      )
    } else if (
      token.startsWith('**') &&
      token.endsWith('**') &&
      token.length >= 4
    ) {
      nodes.push(
        <strong
          key={`${keyPrefix}-b-${tokenIdx++}`}
          className="font-semibold text-foreground"
        >
          {token.slice(2, -2)}
        </strong>,
      )
    } else {
      nodes.push(token)
    }

    lastIndex = start + token.length
    match = INLINE_TOKEN_RE.exec(text)
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }

  return nodes
}

function parseBlocks(raw: string): Array<MarkdownBlock> {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Array<MarkdownBlock> = []
  let i = 0

  while (i < lines.length) {
    const trimmed = lines[i].trim()
    if (!trimmed) {
      i += 1
      continue
    }

    const headingMatch = HEADING_RE.exec(trimmed)
    if (headingMatch) {
      const level = Math.min(4, Math.max(1, headingMatch[1].length)) as
        | 1
        | 2
        | 3
        | 4
      blocks.push({
        type: 'heading',
        level,
        text: headingMatch[2].trim(),
      })
      i += 1
      continue
    }

    if (UL_RE.test(trimmed)) {
      const items: Array<string> = []
      while (i < lines.length) {
        const m = UL_RE.exec(lines[i].trim())
        if (!m) break
        items.push(m[1].trim())
        i += 1
      }
      blocks.push({ type: 'ul', items })
      continue
    }

    if (OL_RE.test(trimmed)) {
      const items: Array<{ marker: string; text: string }> = []
      while (i < lines.length) {
        const m = OL_RE.exec(lines[i].trim())
        if (!m) break
        items.push({ marker: `${m[1]}.`, text: m[2].trim() })
        i += 1
      }
      blocks.push({ type: 'ol', items })
      continue
    }

    const paraLines: Array<string> = []
    while (i < lines.length) {
      const current = lines[i].trim()
      if (
        !current ||
        HEADING_RE.test(current) ||
        UL_RE.test(current) ||
        OL_RE.test(current)
      ) {
        break
      }
      paraLines.push(current)
      i += 1
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', lines: paraLines })
    }
  }

  return blocks
}

/**
 * 轻量安全 Markdown 渲染器（纯 React 节点，零 dangerouslySetInnerHTML）：
 * 支持 ##/###/#### 标题、无序/有序列表、**加粗**、`行内代码` 与段落分段。
 */
export function SimpleMarkdown({
  text,
  className = '',
}: {
  text: string
  className?: string
}) {
  const blocks = parseBlocks(text)
  if (blocks.length === 0) return null

  return (
    <div
      className={`flex min-w-0 flex-col gap-2 text-[13px] leading-relaxed text-text-2 ${className}`}
    >
      {blocks.map((block, bIdx) => {
        if (block.type === 'heading') {
          const headingCls =
            block.level <= 2
              ? 'mt-1 text-[14px] font-semibold text-foreground'
              : block.level === 3
                ? 'mt-0.5 text-[13.5px] font-semibold text-foreground'
                : 'text-[13px] font-semibold text-foreground'
          return (
            <div key={bIdx} className={`min-w-0 break-words ${headingCls}`}>
              {renderInline(block.text, `h-${bIdx}`)}
            </div>
          )
        }

        if (block.type === 'ul') {
          return (
            <ul
              key={bIdx}
              className="m-0 flex min-w-0 list-none flex-col gap-1 p-0"
            >
              {block.items.map((item, idx) => (
                <li
                  key={idx}
                  className="flex min-w-0 items-start gap-2 break-words"
                >
                  <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-text-3" />
                  <span className="min-w-0 flex-1 break-words">
                    {renderInline(item, `ul-${bIdx}-${idx}`)}
                  </span>
                </li>
              ))}
            </ul>
          )
        }

        if (block.type === 'ol') {
          return (
            <ol
              key={bIdx}
              className="m-0 flex min-w-0 list-none flex-col gap-1 p-0"
            >
              {block.items.map((item, idx) => (
                <li
                  key={idx}
                  className="flex min-w-0 items-start gap-1.5 break-words"
                >
                  <span className="shrink-0 font-medium tabular-nums text-text-3">
                    {item.marker}
                  </span>
                  <span className="min-w-0 flex-1 break-words">
                    {renderInline(item.text, `ol-${bIdx}-${idx}`)}
                  </span>
                </li>
              ))}
            </ol>
          )
        }

        return (
          <p key={bIdx} className="m-0 min-w-0 break-words">
            {block.lines.map((line, lIdx) => (
              <Fragment key={lIdx}>
                {lIdx > 0 ? <br /> : null}
                {renderInline(line, `p-${bIdx}-${lIdx}`)}
              </Fragment>
            ))}
          </p>
        )
      })}
    </div>
  )
}
