/**
 * 视频时间轴打点与解析工具：
 * 支持解析与格式化 `[0:15]`、`0:15`、`00:15`、`1:05`、`[12:34]` 等时间轴节点，
 * 供教师端一键打点评语与学员端点击时间胶囊精准跳转播放使用。
 */

export type ExtractedVideoTimestamp = {
  /** 原始匹配串（如 `[0:15]` 或 `00:15`） */
  raw: string
  /** 规范化显示标签（如 `0:15`、`1:05`） */
  label: string
  /** 对应的整数秒数 */
  seconds: number
  /** 在原文中的起始字符偏移 */
  start: number
  /** 在原文中的结束字符偏移 */
  end: number
  /** 该时间点后紧随的简短评语摘录 */
  note: string
}

/** 将秒数格式化为 `M:SS`（如 15 -> `0:15`，65 -> `1:05`）。 */
export function formatVideoTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00'
  const total = Math.max(0, Math.floor(seconds))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function isDigitOrColon(ch: string | undefined): boolean {
  if (!ch) return false
  return (ch >= '0' && ch <= '9') || ch === ':'
}

/**
 * 从评语文本中提取所有时间轴节点（支持 `[0:15]`、`0:15`、`00:12`、`1:05` 等格式），
 * 并尽量附带紧跟在该时间点后的简短文字说明。
 */
export function extractVideoTimestamps(text: string | null | undefined): ExtractedVideoTimestamp[] {
  if (!text) return []
  const pattern = /(\[)?(\d{1,2}):([0-5]\d)(\])?/g
  const rawMatches: Array<{
    raw: string
    label: string
    seconds: number
    start: number
    end: number
  }> = []

  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? -1
    if (start < 0) continue
    const raw = match[0]
    const openBracket = Boolean(match[1])
    const closeBracket = Boolean(match[4])
    // 括号不配对时仅保留纯时间片段，避免吞掉外部单侧括号
    const minutes = Number(match[2])
    const secs = Number(match[3])
    if (!Number.isFinite(minutes) || !Number.isFinite(secs) || secs > 59) continue

    const effectiveStart = openBracket && !closeBracket ? start + 1 : start
    const effectiveEnd = !openBracket && closeBracket ? start + raw.length - 1 : start + raw.length
    const effectiveRaw = text.slice(effectiveStart, effectiveEnd)

    // 避开形如 12:34:56 或数字紧密相连的串
    const before = effectiveStart > 0 ? text[effectiveStart - 1] : undefined
    const after = effectiveEnd < text.length ? text[effectiveEnd] : undefined
    if (isDigitOrColon(before) || isDigitOrColon(after)) continue

    const seconds = minutes * 60 + secs
    rawMatches.push({
      raw: effectiveRaw,
      label: formatVideoTimestamp(seconds),
      seconds,
      start: effectiveStart,
      end: effectiveEnd,
    })
  }

  return rawMatches.map((item, idx) => {
    const nextStart = rawMatches[idx + 1]?.start ?? text.length
    const tail = text
      .slice(item.end, nextStart)
      .replace(/^[\s:：\-—，,、]+/, '')
      .replace(/[\r\n]+/g, ' ')
      .trim()
    return {
      ...item,
      note: tail.slice(0, 80),
    }
  })
}

/** 按秒数去重（保留首次出现的说明），避免界面出现重复跳转胶囊。 */
export function dedupeTimestampsBySecond(items: ExtractedVideoTimestamp[]): ExtractedVideoTimestamp[] {
  const seen = new Set<number>()
  const result: ExtractedVideoTimestamp[] = []
  for (const item of items) {
    if (seen.has(item.seconds)) continue
    seen.add(item.seconds)
    result.push(item)
  }
  return result
}

/** 将视频播放器精准跳转到指定秒数并尝试开始播放（在测试/无媒体环境下静默兜底）。 */
export function seekAndPlayVideo(video: HTMLVideoElement | null | undefined, seconds: number): boolean {
  if (!video) return false
  const target = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  try {
    video.currentTime = target
  } catch {
    // 某些早期 metadata 未就绪状态可能拒绝赋值，交由调用方容错
  }
  try {
    const playResult = video.play?.()
    if (playResult && typeof playResult.catch === 'function') {
      void playResult.catch(() => undefined)
    }
  } catch {
    // 测试环境（jsdom）或浏览器自动播放策略拒绝时静默处理
  }
  return true
}
