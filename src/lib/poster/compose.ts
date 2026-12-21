/**
 * P14 海报合成:服务端 SVG 装饰(1536×1024 横版) + 前端叠加用户照片/标题/评语 → 竖版 PNG。
 *
 * 分层:
 * - 纯函数(buildPosterLayout / wrapPosterLines / posterPngFileName / buildPosterThemeTag):
 *   布局与换行逻辑,jsdom 可测,不碰 canvas。
 * - 薄渲染层(composePosterPng):只做 drawImage/roundRect/fillText,所有排版决定来自纯函数。
 *
 * 边界红线:用户照片只在本机 canvas 短暂使用,从不上传;无照片时占位用主角形象
 * (调用方给 avatarUrl),主角形象也加载不到时画原创吉他小伙伴简笔画兜底。
 */

export const POSTER_CANVAS = { width: 900, height: 1200 } as const
/** 服务端装饰 SVG 的 viewBox 尺寸(routes-poster.mjs POSTER_DIMENSIONS)。 */
export const POSTER_DECORATION_SIZE = { width: 1536, height: 1024 } as const

const FONT_STACK = "'Noto Sans SC','PingFang SC',sans-serif"

/* ── 纯函数:布局 ── */

export type PosterBox = { x: number; y: number; width: number; height: number; radius: number }

export type PosterLayout = {
  /** 照片/主角形象相框(圆角)。 */
  photoFrame: PosterBox
  /** 底部评语面板。 */
  commentPanel: PosterBox
  /** 顶部标题牌匾与日期牌匾的锚点(宽度按文字量渲染时量)。 */
  titleAnchor: { x: number; y: number; height: number }
  themeTagAnchor: { x: number; y: number; height: number }
  dateAnchor: { y: number; height: number; marginRight: number }
  /** 评语正文排版区(面板内缩进后)。 */
  commentText: { x: number; y: number; maxWidth: number; lineHeight: number; maxLines: number; fontSize: number }
}

/** 竖版 3:4 固定布局:顶部标题/日期,中央偏下相框,底部评语面板。 */
export function buildPosterLayout(): PosterLayout {
  const margin = 48
  const panelHeight = 236
  const panelY = POSTER_CANVAS.height - margin - panelHeight
  return {
    photoFrame: { x: 150, y: 246, width: 600, height: 600, radius: 36 },
    commentPanel: { x: margin, y: panelY, width: POSTER_CANVAS.width - margin * 2, height: panelHeight, radius: 24 },
    titleAnchor: { x: margin, y: 48, height: 88 },
    themeTagAnchor: { x: margin, y: 48 + 88 + 14, height: 44 },
    dateAnchor: { y: 48, height: 64, marginRight: margin },
    commentText: { x: margin + 36, y: panelY + 108, maxWidth: POSTER_CANVAS.width - margin * 2 - 72, lineHeight: 44, maxLines: 2, fontSize: 30 },
  }
}

/* ── 纯函数:文案 ── */

/** 主题标签文案:13 主题用《名》主题;自由主题(P13 演出预选等)直接引用。 */
export function buildPosterThemeTag(themeName: string): string {
  const name = themeName.trim()
  return name ? `《${name}》主题` : '自由主题'
}

/** 下载文件名:练习海报-2026-09-07.png。 */
export function posterPngFileName(today: string): string {
  return `练习海报-${today}.png`
}

/** 进 canvas 的评语上限(服务端已限 500;排版再收敛到 140 字,保证两行内可读)。 */
export function clampPosterComment(comment: string, max = 140): string {
  const text = comment.trim()
  if (text.length <= max) return text
  return `${text.slice(0, max - 1)}…`
}

/**
 * 按测量函数换行(逐字贪心);超过 maxLines 时末行省略号收尾。
 * measure 由渲染层注入(canvas measureText),测试可给等宽假测量。
 */
export function wrapPosterLines(
  measure: (text: string) => number,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = []
  let line = ''
  for (const character of text) {
    if (character === '\n') {
      lines.push(line)
      line = ''
      continue
    }
    const next = `${line}${character}`
    if (line && measure(next) > maxWidth) {
      lines.push(line)
      line = character
    } else {
      line = next
    }
  }
  if (line) lines.push(line)
  if (lines.length <= maxLines) return lines
  const visible = lines.slice(0, maxLines)
  let last = visible[visible.length - 1]
  while (last && measure(`${last}…`) > maxWidth) last = last.slice(0, -1)
  visible[visible.length - 1] = `${last}…`
  return visible
}

/* ── 薄渲染层 ── */

export type PosterPalette = { bg: string; accent: string; ink: string }

export type ComposePosterInput = {
  /** 服务端已校验的装饰 SVG 文本或 MiniMax 位图。历史 SVG 继续兼容。 */
  decoration: Blob | string
  palette: PosterPalette
  title: string
  themeName: string
  comment: string
  /** 已格式化的日期,如「2026年9月7日 星期一」。 */
  dateLabel: string
  /** 用户主动上传的照片(只在本机合成,不上传)。 */
  photo?: Blob | null
  /** 无照片时的主角形象素材地址(如 ./assets/generated/avatar-*.webp)。 */
  avatarUrl?: string | null
  /** 已装备的海报边框(商店道具);null 不加。 */
  frameStyle?: 'star' | 'rainbow' | null
}

/** 合成最终海报 PNG(900×1200)。SVG 光栅化失败或 canvas 不可用时抛错,由页面诚实提示。 */
export async function composePosterPng(input: ComposePosterInput): Promise<Blob> {
  const layout = buildPosterLayout()
  const canvas = document.createElement('canvas')
  canvas.width = POSTER_CANVAS.width
  canvas.height = POSTER_CANVAS.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('当前浏览器不支持海报合成')

  const decoration = typeof input.decoration === 'string'
    ? await rasterizeSvg(input.decoration, POSTER_DECORATION_SIZE.width, POSTER_DECORATION_SIZE.height)
    : await loadBlobImage(input.decoration)
  await waitForFonts()

  /* 1. 主题底色 + 装饰 SVG 覆盖铺满(cover 裁切,横版装饰进竖版画布) */
  context.fillStyle = input.palette.bg
  context.fillRect(0, 0, POSTER_CANVAS.width, POSTER_CANVAS.height)
  drawCover(context, decoration, 0, 0, POSTER_CANVAS.width, POSTER_CANVAS.height)

  /* 2. 相框:白边 + 主题色描边;内部裁切绘照片/主角形象/原创小伙伴 */
  await drawPhotoFrame(context, layout, input)

  /* 3. 标题牌匾 + 主题标签 + 日期牌匾 */
  drawTitle(context, layout, input)
  drawDate(context, layout, input)

  /* 4. 底部评语面板 */
  drawCommentPanel(context, layout, input)

  /* 5. 装备的边框道具(星光/彩虹;20261001 原型透明环,失败回退程序绘制) */
  if (input.frameStyle) await drawEquippedFrame(context, input.frameStyle)

  return new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error('海报导出失败')), 'image/png'))
}

/* ── 渲染层私有 ── */

async function waitForFonts(): Promise<void> {
  try {
    const fonts = (document as unknown as { fonts?: { ready?: Promise<unknown> } }).fonts
    if (fonts?.ready) await fonts.ready
  } catch {
    // 字体就绪尽力而为;回退字体可接受
  }
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image()
    element.onload = () => resolve(element)
    element.onerror = () => reject(new Error('图片加载失败'))
    element.src = src
  })
}

async function loadBlobImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob)
  try {
    const element = await loadImageElement(url)
    if (typeof element.decode === 'function') await element.decode().catch(() => undefined)
    return element
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** SVG 文本 → 位图。装饰 SVG 已在服务端过白名单消毒(无脚本/外链/事件),objectURL 光栅化即可。 */
async function rasterizeSvg(svg: string, width: number, height: number): Promise<HTMLImageElement> {
  const image = await loadBlobImage(new Blob([svg], { type: 'image/svg+xml' }))
  if (!image.naturalWidth || !image.naturalHeight) {
    // 部分内核需要显式尺寸才能光栅化 SVG;装饰 SVG 根元素带 viewBox,这里按约定尺寸重试
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('当前浏览器不支持海报合成')
    context.drawImage(image, 0, 0, width, height)
    const fallback = await loadBlobImage(await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('海报装饰渲染失败')), 'image/png')))
    if (!fallback.naturalWidth) throw new Error('海报装饰渲染失败')
    return fallback
  }
  return image
}

function drawCover(context: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, width: number, height: number): void {
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight)
  const drawnWidth = image.naturalWidth * scale
  const drawnHeight = image.naturalHeight * scale
  context.drawImage(image, x + (width - drawnWidth) / 2, y + (height - drawnHeight) / 2, drawnWidth, drawnHeight)
}

async function drawPhotoFrame(context: CanvasRenderingContext2D, layout: PosterLayout, input: ComposePosterInput): Promise<void> {
  const frame = layout.photoFrame
  context.save()
  context.shadowColor = 'rgba(60, 40, 20, .25)'
  context.shadowBlur = 24
  context.shadowOffsetY = 10
  context.fillStyle = '#ffffff'
  roundedRect(context, frame.x, frame.y, frame.width, frame.height, frame.radius)
  context.fill()
  context.restore()

  context.strokeStyle = input.palette.accent
  context.lineWidth = 4
  roundedRect(context, frame.x + 2, frame.y + 2, frame.width - 4, frame.height - 4, frame.radius - 2)
  context.stroke()

  const inset = 14
  const inner = { x: frame.x + inset, y: frame.y + inset, width: frame.width - inset * 2, height: frame.height - inset * 2, radius: frame.radius - inset }
  context.save()
  roundedRect(context, inner.x, inner.y, inner.width, inner.height, inner.radius)
  context.clip()
  context.fillStyle = input.palette.bg
  context.fillRect(inner.x, inner.y, inner.width, inner.height)

  const photo = input.photo ? await loadBlobImage(input.photo).catch(() => null) : null
  if (photo) {
    drawCover(context, photo, inner.x, inner.y, inner.width, inner.height)
  } else {
    const avatar = input.avatarUrl ? await loadImageElement(input.avatarUrl).catch(() => null) : null
    if (avatar && avatar.naturalWidth) {
      /* 主角形象(透明底立绘):contain 居中,底部对齐相框 */
      const scale = Math.min(inner.width / avatar.naturalWidth, inner.height / avatar.naturalHeight) * 0.92
      const drawnWidth = avatar.naturalWidth * scale
      const drawnHeight = avatar.naturalHeight * scale
      context.drawImage(avatar, inner.x + (inner.width - drawnWidth) / 2, inner.y + inner.height - drawnHeight - 12, drawnWidth, drawnHeight)
    } else {
      drawOriginalBuddy(context, inner, input.palette)
    }
  }
  context.restore()
}

/** 无照片且主角形象不可用时的原创占位:弹吉他的小伙伴简笔画(纯 canvas 形状,无版权素材)。 */
function drawOriginalBuddy(context: CanvasRenderingContext2D, box: { x: number; y: number; width: number; height: number }, palette: PosterPalette): void {
  const cx = box.x + box.width / 2
  const ground = box.y + box.height * 0.78
  /* 地面弧线 */
  context.fillStyle = palette.accent
  context.globalAlpha = 0.18
  context.beginPath()
  context.ellipse(cx, ground + 46, box.width * 0.34, 26, 0, 0, Math.PI * 2)
  context.fill()
  context.globalAlpha = 1
  /* 身体 */
  context.fillStyle = palette.accent
  context.beginPath()
  context.ellipse(cx, ground - 96, 92, 108, 0, 0, Math.PI * 2)
  context.fill()
  /* 头 */
  context.fillStyle = '#ffd9b3'
  context.beginPath()
  context.arc(cx, ground - 236, 74, 0, Math.PI * 2)
  context.fill()
  /* 眼睛与微笑 */
  context.fillStyle = palette.ink
  context.beginPath()
  context.arc(cx - 26, ground - 246, 7, 0, Math.PI * 2)
  context.arc(cx + 26, ground - 246, 7, 0, Math.PI * 2)
  context.fill()
  context.strokeStyle = palette.ink
  context.lineWidth = 5
  context.beginPath()
  context.arc(cx, ground - 224, 22, Math.PI * 0.15, Math.PI * 0.85)
  context.stroke()
  /* 吉他:琴身 + 琴颈 + 音孔 */
  context.save()
  context.translate(cx + 64, ground - 108)
  context.rotate(-0.5)
  context.fillStyle = '#b07a45'
  context.beginPath()
  context.ellipse(0, 0, 62, 76, 0, 0, Math.PI * 2)
  context.fill()
  context.fillStyle = '#8a5a2e'
  context.fillRect(-10, -158, 20, 110)
  context.fillStyle = '#5f3d1e'
  context.beginPath()
  context.arc(0, -6, 20, 0, Math.PI * 2)
  context.fill()
  context.restore()
  /* 两颗小星星 */
  context.fillStyle = '#ffd15e'
  star(context, box.x + box.width * 0.2, box.y + box.height * 0.24, 18)
  star(context, box.x + box.width * 0.82, box.y + box.height * 0.18, 13)
}

function star(context: CanvasRenderingContext2D, cx: number, cy: number, radius: number): void {
  context.beginPath()
  for (let index = 0; index < 10; index += 1) {
    const r = index % 2 === 0 ? radius : radius * 0.45
    const angle = (Math.PI / 5) * index - Math.PI / 2
    const px = cx + Math.cos(angle) * r
    const py = cy + Math.sin(angle) * r
    if (index === 0) context.moveTo(px, py)
    else context.lineTo(px, py)
  }
  context.closePath()
  context.fill()
}

function drawTitle(context: CanvasRenderingContext2D, layout: PosterLayout, input: ComposePosterInput): void {
  const { x, y, height } = layout.titleAnchor
  context.textAlign = 'left'
  context.textBaseline = 'alphabetic'
  context.font = `700 44px ${FONT_STACK}`
  const titleWidth = Math.min(context.measureText(input.title).width, POSTER_CANVAS.width - x - 300)
  context.globalAlpha = 0.94
  context.fillStyle = '#ffffff'
  roundedRect(context, x, y, titleWidth + 64, height, 20)
  context.fill()
  context.globalAlpha = 1
  context.fillStyle = input.palette.ink
  context.fillText(input.title, x + 32, y + 58, POSTER_CANVAS.width - x - 300)

  const tag = buildPosterThemeTag(input.themeName)
  context.font = `600 26px ${FONT_STACK}`
  const tagWidth = context.measureText(tag).width + 44
  context.fillStyle = input.palette.accent
  roundedRect(context, x, layout.themeTagAnchor.y, tagWidth, layout.themeTagAnchor.height, 14)
  context.fill()
  context.fillStyle = '#ffffff'
  context.fillText(tag, x + 22, layout.themeTagAnchor.y + 31)
}

function drawDate(context: CanvasRenderingContext2D, layout: PosterLayout, input: ComposePosterInput): void {
  context.font = `600 26px ${FONT_STACK}`
  const width = context.measureText(input.dateLabel).width + 48
  const x = POSTER_CANVAS.width - layout.dateAnchor.marginRight - width
  context.globalAlpha = 0.94
  context.fillStyle = '#ffffff'
  roundedRect(context, x, layout.dateAnchor.y, width, layout.dateAnchor.height, 16)
  context.fill()
  context.globalAlpha = 1
  context.fillStyle = input.palette.ink
  context.fillText(input.dateLabel, x + 24, layout.dateAnchor.y + 41)
}

function drawCommentPanel(context: CanvasRenderingContext2D, layout: PosterLayout, input: ComposePosterInput): void {
  const panel = layout.commentPanel
  context.globalAlpha = 0.95
  context.fillStyle = '#ffffff'
  roundedRect(context, panel.x, panel.y, panel.width, panel.height, panel.radius)
  context.fill()
  context.globalAlpha = 1
  context.strokeStyle = input.palette.accent
  context.lineWidth = 3
  roundedRect(context, panel.x + 1.5, panel.y + 1.5, panel.width - 3, panel.height - 3, panel.radius - 1.5)
  context.stroke()

  /* 「♪ 今日表现」标签 pill */
  const label = '♪ 今日表现'
  context.font = `600 26px ${FONT_STACK}`
  const labelWidth = context.measureText(label).width + 44
  context.fillStyle = input.palette.accent
  roundedRect(context, panel.x + 32, panel.y + 30, labelWidth, 46, 13)
  context.fill()
  context.fillStyle = '#ffffff'
  context.fillText(label, panel.x + 54, panel.y + 62)

  /* 评语正文(纯函数换行) */
  const text = clampPosterComment(input.comment) || '认真练了一会儿吉他，继续加油！'
  context.font = `400 ${layout.commentText.fontSize}px ${FONT_STACK}`
  context.fillStyle = input.palette.ink
  const measure = (value: string) => context.measureText(value).width
  const lines = wrapPosterLines(measure, text, layout.commentText.maxWidth, layout.commentText.maxLines)
  lines.forEach((line, index) => {
    context.fillText(line, layout.commentText.x, layout.commentText.y + index * layout.commentText.lineHeight)
  })

  /* 页脚:应用名,小字 */
  context.font = `400 20px ${FONT_STACK}`
  context.globalAlpha = 0.65
  context.fillStyle = input.palette.ink
  context.textAlign = 'right'
  context.fillText('练吉他 · 吉他陪练', panel.x + panel.width - 28, panel.y + panel.height - 22)
  context.textAlign = 'left'
  context.globalAlpha = 1
}

/* 20261001 原型批次装备边框:商店道具 poster-star/poster-rainbow 对应的中空透明环
   (1664×2496,拉伸到 900×1200 画布,装饰环允许轻微比例差);加载失败回退到程序绘制的
   星光/彩虹双线框,海报导出绝不被边框素材卡住。 */
const EQUIPPED_FRAME_ASSETS: Record<'star' | 'rainbow', string> = {
  star: 'prototype-poster-frame-starlight-20261001-transparent.png',
  rainbow: 'prototype-poster-frame-rainbow-20261001-transparent.png',
}

function equippedFrameUrl(style: 'star' | 'rainbow'): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
  const base = (env?.BASE_URL ?? '/').replace(/\/?$/, '/')
  return `${base}assets/generated/${EQUIPPED_FRAME_ASSETS[style]}`
}

async function drawEquippedFrame(context: CanvasRenderingContext2D, style: 'star' | 'rainbow'): Promise<void> {
  const image = await loadImageElement(equippedFrameUrl(style)).catch(() => null)
  if (image && image.naturalWidth) {
    context.drawImage(image, 0, 0, POSTER_CANVAS.width, POSTER_CANVAS.height)
    return
  }
  drawProgrammaticFrame(context, style)
}

function drawProgrammaticFrame(context: CanvasRenderingContext2D, style: 'star' | 'rainbow'): void {
  if (style === 'star') {
    context.strokeStyle = '#fff0a9'
    context.lineWidth = 20
    context.strokeRect(10, 10, POSTER_CANVAS.width - 20, POSTER_CANVAS.height - 20)
    context.strokeStyle = 'rgba(255,209,94,.55)'
    context.lineWidth = 10
    context.strokeRect(32, 32, POSTER_CANVAS.width - 64, POSTER_CANVAS.height - 64)
    return
  }
  const gradient = context.createLinearGradient(0, 0, POSTER_CANVAS.width, POSTER_CANVAS.height)
  gradient.addColorStop(0, '#ff8a8a')
  gradient.addColorStop(0.25, '#ffd15e')
  gradient.addColorStop(0.5, '#8ad6a1')
  gradient.addColorStop(0.75, '#7fb6d9')
  gradient.addColorStop(1, '#b579c9')
  context.strokeStyle = gradient
  context.lineWidth = 20
  context.strokeRect(10, 10, POSTER_CANVAS.width - 20, POSTER_CANVAS.height - 20)
}

function roundedRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  const r = Math.min(radius, width / 2, height / 2)
  context.beginPath()
  context.moveTo(x + r, y)
  context.lineTo(x + width - r, y)
  context.quadraticCurveTo(x + width, y, x + width, y + r)
  context.lineTo(x + width, y + height - r)
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  context.lineTo(x + r, y + height)
  context.quadraticCurveTo(x, y + height, x, y + height - r)
  context.lineTo(x, y + r)
  context.quadraticCurveTo(x, y, x + r, y)
  context.closePath()
}
