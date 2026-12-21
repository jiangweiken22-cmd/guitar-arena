/**
 * P3 原图查看器(全屏 overlay)。
 * - 适屏/原图切换;双指捏合缩放(pointer events);放大后单指拖动;
 * - 点空白背景关闭,点图片/页面本身不关闭;关闭按钮 ≥44×44px;
 * - PDF 本地画布逐页渲染,上一页/下一页步进器与真实页数。
 * 移动端竖屏优先:所有按钮在 320px 宽度下可点(见 scores.css)。
 */

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { ChevronLeft, ChevronRight, Maximize2, Minimize2, Minus, Pause, Play, Plus, Timer, Volume2, X, ZoomIn } from 'lucide-react'
import { type MetronomeState } from '../../lib/audio/metronome'
import { type ScoreDraft } from '../../lib/omr/scoreDraft'
import { GuitarScorePreview } from '../GuitarScorePreview'
import { usePracticeToolsText } from '../../i18n/practiceToolsResources'
import { useTranslation } from 'react-i18next'
import { PdfCanvas } from './PdfCanvas'

export const MIN_VIEWER_SCALE = 1
export const MAX_VIEWER_SCALE = 6

/* 焦点陷阱选择器与 AppDialog 保持一致(禁用控件与 tabindex="-1" 不参与循环)。 */
const DIALOG_FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])'

export function clampViewerScale(scale: number): number {
  return Math.min(MAX_VIEWER_SCALE, Math.max(MIN_VIEWER_SCALE, scale))
}

/** 捏合缩放:起始缩放 × 当前指距/起始指距(距离为 0 时保持原缩放,防除零)。 */
export function pinchScaleFrom(startScale: number, startDistance: number, nextDistance: number): number {
  if (startDistance <= 0) return clampViewerScale(startScale)
  return clampViewerScale(startScale * (nextDistance / startDistance))
}

function pointerDistance(a: { clientX: number; clientY: number }, b: { clientX: number; clientY: number }): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}

type ScoreViewerProps = {
  title: string
  /** 副标题(谱面类型/技巧摘要),显示在曲名下方;无数据时不渲染。 */
  subtitle?: string
  kind: 'image' | 'pdf'
  /** 本地 blob/data URL(纯六线谱草稿专注模式下可为空串)。 */
  src?: string | null
  pageCount?: number | null
  /** 带真实六线谱事件的草稿:提供后出现「原谱/六线谱」切换(无事件=单谱种,诚实不显示切换)。 */
  tabDraft?: ScoreDraft | null
  /** 沉浸底栏的真实计时控件(开始/暂停/结束并保存),由练习页计时状态机驱动。 */
  timer?: ScoreViewerTimer
  /** 练习页唯一的节拍器实例；查看器仅共享状态与操作，不创建第二个 AudioContext。 */
  metronome?: ScoreViewerMetronome
  initiallyFocused?: boolean
  onClose: () => void
}

export type ScoreViewerTimer = {
  elapsedSeconds: number
  running: boolean
  /** 「结束并保存」是否可用(无计时或保存中时为 false)。 */
  canFinish?: boolean
  onToggle: () => void
  onFinish: () => void
}

export type ScoreViewerMetronome = {
  state: MetronomeState
  error?: string
  onToggle: () => void | Promise<void>
  onStop: () => void
  onBpmChange: (bpm: number) => void
  onVolumeChange: (volume: number) => void
  onTestSound: () => void | Promise<void>
}

/* 沉浸底栏计时数字:MM:SS(与练习页一致) */
function formatViewerClock(totalSeconds: number) {
  const safe = Math.max(0, Math.floor(totalSeconds))
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`
}

export function ScoreViewer({ title, subtitle, kind, src, pageCount, tabDraft, timer, metronome, initiallyFocused = false, onClose }: ScoreViewerProps) {
  const s = usePracticeToolsText()
  const { t } = useTranslation()
  /* 沉浸查看器打开期间锁定页面滚动,卸载(退出沉浸)自动恢复。 */
  useViewerScrollLock(true)
  // Keep in-progress text (including an empty field) across language/beat updates.
  const [tempoInput, setTempoInput] = useState(() => String(metronome?.state.bpm ?? ''))
  const tempoEditingRef = useRef(false)
  useEffect(() => {
    if (!tempoEditingRef.current) setTempoInput(String(metronome?.state.bpm ?? ''))
  }, [metronome?.state.bpm])
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [actualMode, setActualMode] = useState(false)
  const [page, setPage] = useState(1)
  const [pdfPages, setPdfPages] = useState<number | null>(null)
  const [focusMode, setFocusMode] = useState(initiallyFocused)
  const hasSource = Boolean(src)
  const hasTabDraft = Boolean(tabDraft && tabDraft.events.length > 0)
  const [scoreView, setScoreView] = useState<'source' | 'tab'>(() => (src ? 'source' : 'tab'))
  useEffect(() => {
    setPage(1)
    setPdfPages(null)
    if (!src && hasTabDraft) setScoreView('tab')
  }, [src, hasTabDraft])
  const naturalRatioRef = useRef(2)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const overlayRef = useRef<HTMLDivElement | null>(null)
  /* 最新关闭动作:焦点/Escape 监听只挂一次,不随缩放/节拍重渲染重跑(否则输入会被抢焦点)。 */
  const closeHandlerRef = useRef<() => void>(() => undefined)
  const pointersRef = useRef(new Map<number, { clientX: number; clientY: number }>())
  const pinchRef = useRef<{ startDistance: number; startScale: number } | null>(null)
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; baseX: number; baseY: number } | null>(null)
  /* 沉浸查看器自身全屏(对照桌面原型「全屏」按钮);jsdom/旧浏览器无 Fullscreen API 时静默降级 */
  const [isFullscreen, setIsFullscreen] = useState(false)
  /* ≤560px 窄屏:缩放/翻页/适屏从顶栏移到谱面下方的视图行(对照 09 沉浸曲谱)。
     jsdom 无 matchMedia → 恒为宽屏布局,顶栏控件照常渲染(测试契约不变)。 */
  const [narrowView, setNarrowView] = useState(false)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(max-width: 560px)')
    const apply = () => setNarrowView(media.matches)
    apply()
    media.addEventListener?.('change', apply)
    return () => media.removeEventListener?.('change', apply)
  }, [])
  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  }, [])
  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      if (typeof document.exitFullscreen === 'function') void document.exitFullscreen().catch(() => undefined)
      return
    }
    const overlay = overlayRef.current
    if (overlay && typeof overlay.requestFullscreen === 'function') void overlay.requestFullscreen().catch(() => undefined)
  }

  const resetView = () => { setScale(1); setOffset({ x: 0, y: 0 }) }
  /* 原图模式:以图片真实像素显示(fit 基础上 ×naturalRatio);测不到尺寸时按 2 倍兜底 */
  const toggleFitActual = () => {
    if (actualMode) {
      setActualMode(false)
      resetView()
      return
    }
    setActualMode(true)
    setScale(clampViewerScale(naturalRatioRef.current))
    setOffset({ x: 0, y: 0 })
  }

  /* 工具条步进缩放:×1.25 步进,回到 100% 时同时复位拖动位移并退出原图模式 */
  const zoomStep = (direction: 1 | -1) => {
    const next = clampViewerScale(direction > 0 ? scale * 1.25 : scale / 1.25)
    setActualMode(false)
    setScale(next)
    if (next <= MIN_VIEWER_SCALE) setOffset({ x: 0, y: 0 })
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (kind !== 'image') return
    try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* jsdom/旧浏览器无指针捕获 */ }
    pointersRef.current.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY })
    if (pointersRef.current.size === 2) {
      const [first, second] = [...pointersRef.current.values()]
      pinchRef.current = { startDistance: pointerDistance(first, second), startScale: scale }
      dragRef.current = null
    } else if (pointersRef.current.size === 1 && scale > 1) {
      dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, baseX: offset.x, baseY: offset.y }
    }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(event.pointerId)) return
    pointersRef.current.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY })
    if (pinchRef.current && pointersRef.current.size >= 2) {
      const [first, second] = [...pointersRef.current.values()]
      setScale(pinchScaleFrom(pinchRef.current.startScale, pinchRef.current.startDistance, pointerDistance(first, second)))
      return
    }
    const drag = dragRef.current
    if (drag && drag.pointerId === event.pointerId) {
      setOffset({ x: drag.baseX + event.clientX - drag.startX, y: drag.baseY + event.clientY - drag.startY })
    }
  }
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(event.pointerId)
    if (pointersRef.current.size < 2) pinchRef.current = null
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null
    // 双指抬起后若回到适屏,同时清掉拖动位移,回到居中
    if (pointersRef.current.size === 0 && scale <= 1) setOffset({ x: 0, y: 0 })
  }

  /* 图片加载后记录「原图/适屏」像素比,供原图模式换算 */
  const noteNaturalSize = (img: HTMLImageElement) => {
    const fitted = img.clientWidth
    if (img.naturalWidth > 0 && fitted > 0) naturalRatioRef.current = Math.max(1, img.naturalWidth / fitted)
  }

  const totalPages = pdfPages ?? (typeof pageCount === 'number' && pageCount > 0 ? pageCount : null)
  const closeViewer = () => {
    metronome?.onStop()
    onClose()
  }
  useEffect(() => { closeHandlerRef.current = closeViewer })

  /* 弹窗焦点契约(与 AppDialog 等价):
     · 初始焦点落在查看器内第一个可聚焦控件;
     · Tab / Shift+Tab 在查看器内循环,不逃到背景;
     · Escape 关闭(与点关闭按钮同一条 closeViewer 路径,先停共享节拍器);
     · 卸载后把焦点还给打开查看器的元素。
     这里不复用 AppDialog:查看器是固定全屏、非 portal 的业务弹层,
     AppDialog 的基类样式会改变它的布局;且 onClose 每次渲染都是新函数,
     复用会让焦点副作用随每次缩放/节拍输入重跑,打断正在编辑的 BPM。 */
  useEffect(() => {
    if (typeof document === 'undefined') return
    const overlay = overlayRef.current
    if (!overlay) return
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusables = () => Array.from(overlay.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE))
    ;(focusables()[0] ?? overlay).focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeHandlerRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        event.preventDefault()
        overlay.focus()
        return
      }
      const firstItem = items[0]
      const lastItem = items[items.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === firstItem || active === overlay || !overlay.contains(active))) {
        event.preventDefault()
        lastItem.focus()
      } else if (!event.shiftKey && (active === lastItem || !overlay.contains(active))) {
        event.preventDefault()
        firstItem.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      if (previousFocus && previousFocus.isConnected) previousFocus.focus()
    }
  }, [])

  /* 缩放/适屏/翻页控件抽出复用:宽屏放顶栏右侧(桌面原型),窄屏放谱面下方视图行(09 原型)。
     两种布局互斥渲染,同一控件同一时刻只出现一次,aria 查询不会撞车;
     六线谱视图下这些原图控件整体隐藏(切回原谱恢复)。 */
  const zoomControls = scoreView === 'source' ? <div className="score-viewer-zoom" role="group" aria-label={s('缩放')}>
    <button type="button" className="score-viewer-btn score-viewer-zoom-btn" aria-label={s('缩小')} disabled={scale <= MIN_VIEWER_SCALE} onClick={() => zoomStep(-1)}><Minus size={16} /></button>
    <span className="score-viewer-zoom-val">{Math.round(scale * 100)}%</span>
    <button type="button" className="score-viewer-btn score-viewer-zoom-btn" aria-label={s('放大')} disabled={scale >= MAX_VIEWER_SCALE} onClick={() => zoomStep(1)}><Plus size={16} /></button>
  </div> : null
  const fitButton = kind === 'image' && scoreView === 'source' ? <button type="button" className="score-viewer-btn" aria-pressed={actualMode} aria-label={s(actualMode ? '切换为适屏查看' : '切换为原图查看')} onClick={toggleFitActual}>
    <ZoomIn size={17} />{s(actualMode ? '适屏' : '原图')}
  </button> : null
  const pagerControls = kind === 'pdf' && scoreView === 'source' ? <div className="score-viewer-pager" role="group" aria-label={s('PDF 翻页')}>
    <button type="button" className="score-viewer-btn" aria-label={s('上一页')} disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}><ChevronLeft size={18} /></button>
    <span className="score-viewer-page-no">{totalPages ? s('第 {{page}} 页 / 共 {{total}} 页', { page, total: totalPages }) : s('第 {{page}} 页', { page })}</span>
    <button type="button" className="score-viewer-btn" aria-label={s('下一页')} disabled={totalPages === null || page >= totalPages} onClick={() => setPage((value) => value + 1)}><ChevronRight size={18} /></button>
  </div> : null

  return <div ref={overlayRef} className={`score-viewer-overlay${focusMode ? ' is-focus-mode' : ''}`} role="dialog" aria-modal="true" aria-label={s('曲谱放大查看')} tabIndex={-1} onClick={closeViewer}>
    {/* 顶栏:返回练习(左) + 曲名/副标题(中) + 缩放/翻页/全屏(右),对照沉浸曲谱原型 */}
    <div className="score-viewer-toolbar" onClick={(event) => event.stopPropagation()}>
      <button type="button" className="score-viewer-btn score-viewer-back" aria-label={s('返回练习')} onClick={closeViewer}><ChevronLeft size={18} /><span>{s('返回练习')}</span></button>
      <button type="button" className="score-viewer-btn practice-focus-toggle" aria-pressed={focusMode} onClick={() => setFocusMode((value) => !value)}>{focusMode ? '退出专注' : '专注看谱'}</button>
      <span className="score-viewer-heading">
        <span className="score-viewer-title">{title}</span>
        {subtitle && <span className="score-viewer-subtitle">{subtitle}</span>}
      </span>
      {!narrowView && zoomControls}
      {!narrowView && fitButton}
      {!narrowView && pagerControls}
      {!narrowView && <button type="button" className="score-viewer-btn score-viewer-fullscreen" aria-pressed={isFullscreen} aria-label={s(isFullscreen ? '退出全屏' : '全屏')} onClick={toggleFullscreen}>
        {isFullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}<span>{s(isFullscreen ? '退出全屏' : '全屏')}</span>
      </button>}
      <button type="button" className="score-viewer-btn score-viewer-close" aria-label={s('关闭曲谱放大')} onClick={closeViewer}><X size={19} /></button>
    </div>
    {/* 谱面切换(对照 07/09 原型顶部 tabs):原谱 = 上传照片/PDF 原样;六线谱 = 识谱草稿渲染。
        两种谱面都有真实数据才显示;照片直存(草稿无事件)诚实保持单视图。 */}
    {hasSource && hasTabDraft && <div className="score-viewer-tabs" role="group" aria-label={s('谱面视图')} onClick={(event) => event.stopPropagation()}>
      <button type="button" aria-pressed={scoreView === 'source'} onClick={() => setScoreView('source')}>{s('原谱')}</button>
      <button type="button" aria-pressed={scoreView === 'tab'} onClick={() => setScoreView('tab')}>{s('六线谱')}</button>
    </div>}
    {(!hasSource || scoreView === 'tab') && tabDraft
      ? <div className="score-viewer-stage score-viewer-tabview" onClick={(event) => event.stopPropagation()}>
          <GuitarScorePreview draft={tabDraft} />
        </div>
      : kind === 'image'
      ? <div
          className={`score-viewer-stage${scale > 1 ? ' is-zoomed' : ''}`}
          ref={stageRef}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
        >
          <img
            src={src ?? ''}
            alt={s('{{title}}曲谱放大图', { title })}
            draggable={false}
            onLoad={(event) => noteNaturalSize(event.currentTarget)}
            style={scale > 1 ? { transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` } : undefined}
          />
        </div>
      : <div className="score-viewer-stage score-viewer-pdf" onClick={(event) => event.stopPropagation()}>
          <PdfCanvas title={s('{{title}} 第 {{page}} 页', { title, page })} src={src ?? ''} page={page} scale={scale} onPages={setPdfPages} className="score-viewer-pdf-frame" />
        </div>}
    {/* 窄屏视图行(对照 09 沉浸曲谱):缩放 + 页码 + 适屏,置于谱面与底栏之间;宽屏这些控件在顶栏 */}
    {narrowView && (zoomControls !== null || pagerControls !== null || fitButton !== null) && <div className="score-viewer-viewbar" onClick={(event) => event.stopPropagation()}>
      {zoomControls}
      {pagerControls}
      {fitButton}
    </div>}
    {/* 底栏(对照沉浸曲谱原型):共享真实节拍器 + 开始/暂停/结束(真实计时) + 练习计时。
        计时固定在底栏,移动端亦保持在底部安全区之上。 */}
    <div className="score-viewer-controlbar" role="region" aria-label={s('曲谱练习工具')} tabIndex={0} onClick={(event) => event.stopPropagation()}>
      {metronome && <div className="score-viewer-metro">
        <button type="button" aria-pressed={metronome.state.playing} aria-label={t(metronome.state.playing ? 'practice.stop' : metronome.state.resumeRequired ? 'practice.continue' : 'practice.start')} className={`score-viewer-switch${metronome.state.playing ? ' is-on' : ''}`} onClick={() => void metronome.onToggle()}><i aria-hidden="true" /></button>
        <span className="score-viewer-metro-label">{t('practice.metronome')}</span>
        <span className="score-viewer-metro-stepper">
          <button type="button" aria-label={t('practice.decreaseTempo')} onClick={() => metronome.onBpmChange(metronome.state.bpm - 5)}><Minus size={14} /></button>
          <input type="number" min={40} max={200} step={1} value={tempoInput} aria-label={t('practice.tempo')}
            onFocus={() => { tempoEditingRef.current = true }}
            onChange={(event) => { setTempoInput(event.target.value); metronome.onBpmChange(event.target.valueAsNumber) }}
            onBlur={() => { tempoEditingRef.current = false; setTempoInput(String(metronome.state.bpm)) }} />
          <button type="button" aria-label={t('practice.increaseTempo')} onClick={() => metronome.onBpmChange(metronome.state.bpm + 5)}><Plus size={14} /></button>
        </span>
        <button type="button" className="score-viewer-test-sound" aria-label={t('practice.preview')} onClick={() => void metronome.onTestSound()}><Volume2 size={16} /></button>
      </div>}
      {timer && <div className="score-viewer-play">
        <button type="button" className="score-viewer-play-toggle" aria-label={s(timer.running ? '暂停' : timer.elapsedSeconds > 0 ? '继续' : '开始计时')} onClick={timer.onToggle}>
          {timer.running ? <Pause size={22} fill="currentColor" aria-hidden="true" /> : <Play size={22} fill="currentColor" aria-hidden="true" />}
        </button>
        <button type="button" className="score-viewer-play-finish" disabled={!timer.canFinish} onClick={timer.onFinish}>{s('结束并保存')}</button>
      </div>}
      {metronome && <div className="score-viewer-volume">
        <Volume2 size={16} aria-hidden="true" />
        <input type="range" min={0} max={100} value={Math.round(metronome.state.volume * 100)} aria-label={t('practice.volume')} onChange={(event) => metronome.onVolumeChange(Number(event.target.value) / 100)} />
        <span className="score-viewer-volume-val">{Math.round(metronome.state.volume * 100)}%</span>
      </div>}
      {metronome?.error && <span role="alert">{metronome.error}</span>}
      {timer && <div className="score-viewer-clock">
        <Timer size={15} aria-hidden="true" />
        <span>{s('练习计时')}</span>
        <b>{formatViewerClock(timer.elapsedSeconds)}</b>
      </div>}
    </div>
    <span className="score-zoom-hint">{s('点空白处收起')}</span>
  </div>
}

/** 查看器打开期间锁住 body 滚动(组件卸载自动恢复)。 */
export function useViewerScrollLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof document === 'undefined') return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previous }
  }, [active])
}
