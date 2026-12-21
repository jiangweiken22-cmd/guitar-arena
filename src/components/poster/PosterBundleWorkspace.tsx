/**
 * P7 海报双卡工作区(计划 §13 双卡片海报 / §6 统一视觉)。
 *
 * 布局(对齐高保真参考「海报双卡工作区」):视觉卡(MiniMax 无文字位图 + 前端标题排版,
 * 插画感圆角边框)+ 文字卡(React 日记风排版日期/昵称/曲目/分钟/连续天数/点评摘要/
 * 做得好/下次重点/当前技能/主角头像/主题色);移动端上下堆叠、卡头悬浮于插画,
 * 桌面三栏:双卡并排 + 右侧「编辑工具」栏(角色/主题),卡内底部下载按钮。
 *
 * 诚实边界:
 * - 视觉素材只走服务端 MiniMax 图片主链;生成中/失败/未配置一律显示「素材生成中/稍后重试」,
 *   绝不伪造素材;502 时文字卡仍照常渲染(服务端照常返回文字卡数据);
 * - 角色选择只读 GET /characters;历史海报冻结角色快照(换主角后旧海报仍显示旧角色);
 * - 历史视觉卡可按 sourceBundleId 重试；服务端保留角色版本、文字卡和主题，新建副本；
 * - 不出现准确率/跟弹/麦克风判分;分钟只是练习时长;
 * - 儿童安全文案:不批评、不羞耻、不施压。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  CalendarDays,
  ChevronDown,
  Clock3,
  Download,
  Flame,
  History,
  ImagePlus,
  Images,
  Loader2,
  Music2,
  Palette,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  WandSparkles,
  X,
} from 'lucide-react'
import { FEATURE_FLAGS } from '../../config/feature-flags'
import { ApiError } from '../../lib/api/client'
import {
  bundleAssetUrl,
  createPosterBundle,
  fetchBundleVisual,
  listPosterBundles,
  listPosterCharacters,
  type PosterBundle,
  type PosterCharacterOption,
  type PosterRoster,
} from '../../lib/api/posterBundle'
import {
  COPYRIGHT_GENERALIZE_HINT,
  hitsProtectedName,
  POSTER_THEMES,
  posterThemeById,
} from '../../lib/poster/posterThemes'
import { bundleTitleOf, rememberBundleTitle } from '../../lib/poster/bundleTitles'
import {
  composeBundleCardsPng,
  composeTextCardPng,
  composeVisualCardPng,
  posterBundlePngFileName,
  textCardValues,
} from './bundleCompose'
import './poster-bundle.css'

const TITLE_LIMIT = 24
const MOOD_LIMIT = 60
const DEFAULT_TITLE = '每一步都算数'

type WorkspaceStatus = 'idle' | 'generating' | 'ready' | 'failed'
type DownloadKind = 'visual' | 'text' | 'bundle'

function formatBundleDate(date: string | undefined, createdAt: string): string {
  const raw = date || createdAt.slice(0, 10)
  const match = /(\d{4})-(\d{2})-(\d{2})/.exec(raw)
  if (!match) return raw || '今天'
  const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'long', timeZone: 'Asia/Shanghai' })
    .format(new Date(`${match[1]}-${match[2]}-${match[3]}T12:00:00+08:00`))
  return `${match[1]}年${Number(match[2])}月${Number(match[3])}日 ${weekday}`
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL?.(url), 10_000)
}

/** 角色头像:有素材用素材,没有就用首字圆牌(诚实,不伪造)。 */
function CharacterAvatar({ name, assetUrl, accent }: { name: string; assetUrl: string | null; accent?: string }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [assetUrl])
  if (assetUrl && !failed) return <img className="pbw-avatar" src={assetUrl} alt="" loading="lazy" data-image-fallback-chain="pending" onError={() => setFailed(true)} />
  return (
    <span className="pbw-avatar pbw-avatar-fallback" style={accent ? { background: accent } : undefined} aria-hidden="true">
      {name.trim().charAt(0) || '琴'}
    </span>
  )
}

/** A broken private media URL must never collapse a history row into a blank
 * image. Keep the row actionable so the user can still load its text card and
 * generate a fresh visual card. */
function BundleHistoryThumb({ item }: { item: PosterBundle }) {
  const [failed, setFailed] = useState(item.status !== 'generated' || !item.visualAssetPath)
  useEffect(() => {
    setFailed(item.status !== 'generated' || !item.visualAssetPath)
  }, [item.id, item.status, item.visualAssetPath])
  if (failed) {
    return (
      <span className="pbw-history-thumb is-failed" aria-label="视觉卡不可用">
        <ImagePlus size={16} aria-hidden="true" />
        <small>视觉卡待重试</small>
      </span>
    )
  }
  return (
    <img
      className="pbw-history-thumb"
      src={bundleAssetUrl(item.visualAssetPath!)}
      alt=""
      loading="lazy"
      data-image-fallback-chain="pending"
      onError={() => setFailed(true)}
    />
  )
}

export function PosterBundleWorkspace({ onOpenLegacy }: { onOpenLegacy?: () => void } = {}) {
  const rosterEnabled = FEATURE_FLAGS['character-roster-v2']

  /* ── 出场角色(只读;roster 关闭时不请求,生成走服务端默认主角) ── */
  const [characters, setCharacters] = useState<PosterCharacterOption[] | null>(null)
  const [roster, setRoster] = useState<PosterRoster | null>(null)
  const [charactersError, setCharactersError] = useState(false)
  const [selectedCharacterId, setSelectedCharacterId] = useState<string | null>(null)
  useEffect(() => {
    if (!rosterEnabled) return
    let cancelled = false
    listPosterCharacters()
      .then((result) => {
        if (cancelled) return
        setCharacters(result.characters)
        setRoster(result.roster)
      })
      .catch(() => { if (!cancelled) setCharactersError(true) })
    return () => { cancelled = true }
  }, [rosterEnabled])

  const orderedCharacters = useMemo(() => {
    if (!characters) return []
    const rank = (character: PosterCharacterOption) =>
      character.stageStatus === 'protagonist' ? 0 : character.stageStatus === 'companion' ? 1 : 2
    return [...characters].sort((a, b) => rank(a) - rank(b))
  }, [characters])

  /* ── 主题 / 标题 / 练习氛围 ── */
  const [themeId, setThemeId] = useState(POSTER_THEMES[0].id)
  const [title, setTitle] = useState(DEFAULT_TITLE)
  const [mood, setMood] = useState('')
  const theme = posterThemeById(themeId) ?? POSTER_THEMES[0]
  const copyrightHint = hitsProtectedName(title) || hitsProtectedName(mood)

  /* ── 生成状态与当前工作区海报 ── */
  const [status, setStatus] = useState<WorkspaceStatus>('idle')
  const [error, setError] = useState('')
  const [sanitizedNotice, setSanitizedNotice] = useState(false)
  const [bundle, setBundle] = useState<PosterBundle | null>(null)
  const [visualLoadError, setVisualLoadError] = useState(false)
  const [viewingHistoryId, setViewingHistoryId] = useState<string | null>(null)
  const generationRef = useRef(0)

  /* ── 历史海报(快照冻结) ── */
  const [history, setHistory] = useState<PosterBundle[] | null>(null)
  const [historyError, setHistoryError] = useState(false)
  const refreshHistory = useCallback(async () => {
    try {
      setHistory(await listPosterBundles())
      setHistoryError(false)
    } catch {
      setHistoryError(true)
    }
  }, [])
  useEffect(() => { void refreshHistory() }, [refreshHistory])

  const [downloading, setDownloading] = useState('')
  const [notice, setNotice] = useState('')
  /* 移动端「编辑工具」可折叠(参考手机图:卡片之后、下载按钮之前);桌面始终展开 */
  const [toolsOpen, setToolsOpen] = useState(true)

  const generate = async (sourceBundle?: PosterBundle) => {
    const generationId = ++generationRef.current
    setStatus('generating')
    setError('')
    setNotice('')
    setSanitizedNotice(false)
    setVisualLoadError(false)
    setViewingHistoryId(sourceBundle?.id ?? null)
    try {
      const outcome = await createPosterBundle(sourceBundle ? { sourceBundleId: sourceBundle.id } : {
        title: title.trim(),
        ...(selectedCharacterId ? { characterId: selectedCharacterId } : {}),
        theme: theme.id,
        ...(mood.trim() ? { practiceMood: mood.trim() } : {}),
        palette: [theme.swatch.accent, theme.swatch.bg, theme.swatch.ink],
      })
      if (generationId !== generationRef.current) return
      if (outcome.sanitized) setSanitizedNotice(true)
      /* 标题持久化:服务端快照是跨设备权威；本机登记簿继续兼容旧服务端/旧记录。 */
      const persistTitle = (generated: PosterBundle): PosterBundle => {
        /* New servers persist the canonical title; localStorage remains a
           compatibility cache for old servers/records. */
        const ownTitle = typeof generated.title === 'string' ? generated.title : sourceBundle ? bundleTitleOf(sourceBundle) : title.trim()
        rememberBundleTitle(generated.id, ownTitle)
        return typeof generated.title === 'string' ? generated : { ...generated, title: ownTitle }
      }
      if (!outcome.ok) {
        /* 诚实失败:文字卡照常展示,视觉卡显示「素材生成中/稍后重试」 */
        setBundle(outcome.bundle ? persistTitle(outcome.bundle) : sourceBundle ?? null)
        setStatus('failed')
        setError(outcome.code === 'POSTER_QC_REJECTED'
          ? '插画没有通过角色与画面质量检查，已保留文字卡，可以按原记录重试。'
          : outcome.code === 'MINIMAX_UNAVAILABLE' || outcome.code === 'KIMI_UNAVAILABLE'
          ? '素材生成服务暂时不可用，请稍后再试。'
          : outcome.code === 'MINIMAX_RATE_LIMIT' || outcome.code === 'KIMI_RATE_LIMIT'
            ? '素材生成有点忙，稍等一会儿再试一次吧。'
            : '这次视觉素材没有画出来，可以再试一次。')
        void refreshHistory()
        return
      }
      setBundle(persistTitle(outcome.bundle))
      setStatus('ready')
      void refreshHistory()
      /* §七:生成成功自动滚动到当前结果 */
      window.setTimeout(() => {
        if (typeof document === 'undefined') return
        document.querySelector('.pbw-actions-zone')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
      }, 120)
    } catch (cause) {
      if (generationId !== generationRef.current) return
      setStatus('failed')
      setBundle(sourceBundle ?? null)
      setViewingHistoryId(sourceBundle?.id ?? null)
      setError(cause instanceof ApiError && cause.status === 0
        ? '网络好像断开了，检查一下网络再试一次吧。'
        : cause instanceof ApiError
          ? cause.message
          : '这次海报没有生成成功，可以再试一次。')
    }
  }

  /** 下载:视觉卡(取回素材→叠加标题)/文字卡(纯前端排版)/合并卡(两张并排)。
      标题一律用目标海报自己记录里的标题(bundleTitleOf),绝不用当前草稿标题——
      否则下载历史海报会出现「旧插画 + 新标题」错乱(审查 P0)。 */
  const download = async (kind: DownloadKind, target: PosterBundle) => {
    if (downloading) return
    setDownloading(`${target.id}:${kind}`)
    setNotice('')
    const date = target.textCardData.date ?? target.createdAt.slice(0, 10)
    try {
      if (kind === 'text') {
        downloadBlob(await composeTextCardPng(target), posterBundlePngFileName('text', date))
      } else {
        if (!target.visualAssetPath) throw new Error('视觉素材缺失')
        const visualBlob = await fetchBundleVisual(target.visualAssetPath)
        const visualPng = await composeVisualCardPng(visualBlob, {
          title: bundleTitleOf(target),
          themeName: target.theme,
          themeColor: target.textCardData.themeColor,
        })
        if (kind === 'visual') {
          downloadBlob(visualPng, posterBundlePngFileName('visual', date))
        } else {
          const textPng = await composeTextCardPng(target)
          downloadBlob(await composeBundleCardsPng(visualPng, textPng), posterBundlePngFileName('bundle', date))
        }
      }
    } catch {
      setNotice('这张海报的素材暂时取不回来，稍后再试吧')
    } finally {
      setDownloading('')
    }
  }

  /** Share the same exported combined card that users can download.  Older
      browsers/iOS webviews may not expose file sharing, so fall back to a
      local download instead of claiming that sharing succeeded. */
  const share = async (target: PosterBundle) => {
    if (!target.visualAssetPath || downloading) return
    setDownloading(`${target.id}:share`)
    setNotice('')
    const date = target.textCardData.date ?? target.createdAt.slice(0, 10)
    try {
      const visualBlob = await fetchBundleVisual(target.visualAssetPath)
      const visualPng = await composeVisualCardPng(visualBlob, {
        title: bundleTitleOf(target),
        themeName: target.theme,
        themeColor: target.textCardData.themeColor,
      })
      const textPng = await composeTextCardPng(target)
      const merged = await composeBundleCardsPng(visualPng, textPng)
      const file = new File([merged], posterBundlePngFileName('bundle', date), { type: 'image/png' })
      const navigatorWithShare = navigator as Navigator & { canShare?: (data: ShareData) => boolean; share?: (data: ShareData) => Promise<void> }
      if (typeof navigatorWithShare.canShare === 'function' && typeof navigatorWithShare.share === 'function'
        && navigatorWithShare.canShare({ files: [file] })) {
        await navigatorWithShare.share({ files: [file], title: bundleTitleOf(target) || '练吉他练习海报' })
      } else {
        downloadBlob(merged, posterBundlePngFileName('bundle', date))
        setNotice('这台设备不支持直接分享，双卡海报已保存下来，可以到相册里分享啦')
      }
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
        setNotice('海报暂时无法分享，稍后再试吧')
      }
    } finally {
      setDownloading('')
    }
  }

  const loadHistory = (item: PosterBundle) => {
    generationRef.current += 1
    setBundle(item)
    setViewingHistoryId(item.id)
    setStatus(item.status === 'generated' ? 'ready' : 'failed')
    setVisualLoadError(false)
    setError(item.status === 'failed'
      ? item.errorMessage?.startsWith('POSTER_QC_REJECTED')
        ? '当时的插画没有通过角色与画面质量检查；文字卡已保留，可以按原记录重试。'
        : '这张海报的视觉素材当时没有生成成功；文字卡已保留，可以按原记录重试。'
      : '')
    setNotice('')
    /* 标题回填(审查 P0):输入框显示这张海报自己的标题;旧记录没有存过标题,
       bundleTitleOf 回填默认标题,与下载/预览口径一致 */
    setTitle(bundleTitleOf(item))
  }

  const backToDraft = () => {
    setBundle(null)
    setViewingHistoryId(null)
    setStatus('idle')
    setError('')
    setVisualLoadError(false)
  }

  const generating = status === 'generating'
  const cardValues = bundle ? textCardValues(bundle.textCardData) : null
  /* Keep the text card visually useful before the first generation. These are
     explicit honest fallbacks, never a fabricated practice record. */
  const previewCardValues = cardValues ?? textCardValues({
    theme: theme.name,
    themeColor: theme.swatch.accent,
  })
  const visualUrl = bundle?.visualAssetPath ? bundleAssetUrl(bundle.visualAssetPath) : null
  const visualAvailable = Boolean(status === 'ready' && visualUrl && !visualLoadError)
  /* 预览标题(审查 P0):已有海报(新生成或历史载入)一律展示这张海报自己记录里的标题,
     与下载口径一致;还没生成过才预览当前草稿标题 */
  const previewTitle = bundle ? bundleTitleOf(bundle) : title.trim()

  return (
    <main className="pbw">
      <header className="pbw-header">
        <h1>海报双卡工作区</h1>
        <p>一张主题插画，一张文字日记。主题插画由 AI 绘师绘制（不含文字），所有中文都在这台设备上准确排版。</p>
        <div className="pbw-history-shortcuts">
          <button type="button" className="pbw-btn pbw-btn-quiet" onClick={() => document.getElementById('poster-bundle-history')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })}>
            查看历史双卡{history && history.length > 0 ? `（${history.length} 张）` : ''}
          </button>
          {onOpenLegacy && <button type="button" className="pbw-btn pbw-btn-quiet" onClick={onOpenLegacy}>查看历史单卡海报</button>}
        </div>
        {history && history.some((item) => item.status === 'failed') && (
          <p className="pbw-history-hint" role="status">
            历史列表里有未完成的视觉卡；点对应的「查看双卡」可以先查看当时保存的文字卡，再重新生成新的视觉卡。
          </p>
        )}
      </header>

      {/* 双卡工作区:卡片区 + 编辑工具栏 + 操作区;移动端堆叠,桌面三栏(参考图布局) */}
      <div className="pbw-workspace">
        {/* 1. 双卡预览:视觉卡(插画感边框) + 文字卡(日记风排版) */}
        <section className="pbw-cards" aria-label="双卡预览">
          {/* 视觉卡:MiniMax 无文字位图 + 前端标题排版 */}
          <figure className="pbw-card pbw-card-visual" data-testid="visual-card">
            <div className="pbw-card-head">
              <span className="pbw-card-label">主题海报预览</span>
              <span className="pbw-tag pbw-tag-visual">主题海报</span>
              <button
                className="pbw-btn pbw-btn-card pbw-btn-visual"
                type="button"
                disabled={!bundle || !visualAvailable || downloading !== ''}
                onClick={() => { if (bundle) void download('visual', bundle) }}
              >
                <Download size={15} />下载主题海报
              </button>
            </div>
            <div className="pbw-stage pbw-stage-visual">
              {visualAvailable && status === 'ready' ? (
                <>
                  <img
                    className="pbw-visual-image"
                    src={visualUrl!}
                    alt={`${bundle?.theme ?? ''}主题视觉海报`}
                    data-image-fallback-chain="pending"
                    onError={() => setVisualLoadError(true)}
                  />
                  {previewTitle && (
                    <div className="pbw-visual-title">
                      <span className="pbw-visual-theme">《{bundle?.theme ?? theme.name}》</span>
                      <b>{previewTitle}</b>
                      <i>{bundle?.characterSnapshot.name ?? ''}</i>
                    </div>
                  )}
                </>
              ) : (
                <div className={`pbw-visual-placeholder${status === 'failed' ? ' is-failed' : ''}`} role={status === 'failed' ? 'alert' : undefined}>
                  {generating ? (
                    <><Loader2 size={28} className="pbw-spin" /><b>素材生成中…</b><small>插画绘制需要一点时间，可以离开这页，画好的海报会出现在下方历史里。</small></>
                  ) : status === 'failed' ? (
                    <><ImagePlus size={28} /><b>视觉卡生成失败</b><small>{error}</small></>
                  ) : visualLoadError || (bundle && !visualUrl) ? (
                    <>
                      <ImagePlus size={28} />
                      <b>视觉卡暂时取不到</b>
                      <small>文字排版卡仍然保留；可以保留原角色和练习记录，重试生成视觉卡。</small>
                      <button type="button" className="pbw-btn pbw-btn-quiet pbw-btn-small" onClick={() => { if (bundle) void generate(bundle) }}>
                        <RotateCcw size={14} />按原记录重试视觉卡
                      </button>
                    </>
                  ) : (
                    <><Sparkles size={28} /><b>还没有视觉卡</b><small>选好主题和角色，点下方「生成双卡海报」。</small></>
                  )}
                </div>
              )}
            </div>
          </figure>

          {/* 文字卡:React 排版,字段来自服务端 textCardData;没有就诚实「暂无」 */}
          <figure
            className="pbw-card pbw-card-text"
            data-testid="text-card"
            style={({ '--pbw-theme': previewCardValues.themeColor } as CSSProperties)}
          >
            <div className="pbw-card-head">
              <span className="pbw-card-label">文字排版预览</span>
              <span className="pbw-tag pbw-tag-text">文字排版卡</span>
              <button
                className="pbw-btn pbw-btn-card pbw-btn-textdl"
                type="button"
                disabled={!bundle || downloading !== ''}
                onClick={() => { if (bundle) void download('text', bundle) }}
              >
                <Download size={15} />下载文字排版卡
              </button>
            </div>
            <div className="pbw-stage pbw-stage-text">
              {
                <div className="pbw-text-body">
                  <header className="pbw-text-head">
                    <b>《{previewCardValues.theme}》练习纪念</b>
                  </header>
                  <blockquote className="pbw-text-quote">“{previewCardValues.commentSummary}”</blockquote>
                  <dl className="pbw-text-stats">
                    <div><dt><Music2 size={14} aria-hidden="true" />练习曲目</dt><dd>{previewCardValues.scoreTitle}</dd></div>
                    <div><dt><Clock3 size={14} aria-hidden="true" />练习时长</dt><dd>{previewCardValues.minutesToday} 分钟</dd></div>
                    <div><dt><CalendarDays size={14} aria-hidden="true" />完成日期</dt><dd>{formatBundleDate(previewCardValues.date, bundle?.createdAt ?? new Date().toISOString())}</dd></div>
                    <div><dt><Flame size={14} aria-hidden="true" />连续打卡</dt><dd>{previewCardValues.streakDays} 天</dd></div>
                  </dl>
                  {previewCardValues.strengths.length > 0 && (
                    <p className="pbw-text-line"><b>做得好</b>{previewCardValues.strengths.join('、')}</p>
                  )}
                  <p className="pbw-text-line"><b>下次重点</b>{previewCardValues.nextFocus}</p>
                  {previewCardValues.currentSkills.length > 0 && (
                    <p className="pbw-text-line"><b>当前技能</b>{previewCardValues.currentSkills.join('、')}</p>
                  )}
                  <div className="pbw-text-who">
                    <span className="pbw-text-sign"><small>出场：{bundle?.characterSnapshot.name ?? '当前主角'}</small><b>—— {previewCardValues.nickname}</b></span>
                    <CharacterAvatar name={bundle?.characterSnapshot.name ?? '当前主角'} assetUrl={previewCardValues.protagonistAvatar} accent={previewCardValues.themeColor} />
                  </div>
                </div>
              }
            </div>
          </figure>
        </section>

        {/* 2. 编辑工具栏:出场角色 + 主题与文字(对应参考图右侧「编辑工具」);移动端可折叠 */}
        <button
          type="button"
          className="pbw-tools-toggle"
          aria-expanded={toolsOpen}
          aria-controls="pbw-rail"
          onClick={() => setToolsOpen((open) => !open)}
        >
          <SlidersHorizontal size={15} aria-hidden="true" />编辑工具
          <ChevronDown size={16} className="pbw-tools-chevron" aria-hidden="true" />
        </button>
        <div className={`pbw-rail${toolsOpen ? '' : ' is-collapsed'}`} id="pbw-rail">
          {/* 出场角色:当前主角/配角/候选(roster-v2);历史版本从历史海报载入 */}
          {rosterEnabled && (
            <section className="pbw-panel" aria-label="选择出场角色">
              <span className="pbw-kicker"><UserRound size={13} />选择出场角色</span>
              {charactersError && <p className="pbw-muted">暂时读不到角色列表，将使用当前主角生成。</p>}
              {!charactersError && characters === null && <p className="pbw-muted">角色列表加载中…</p>}
              {orderedCharacters.length > 0 && (
                <div className="pbw-character-row" role="radiogroup" aria-label="出场角色">
                  {orderedCharacters.map((character) => {
                    const selected = selectedCharacterId === null
                      ? roster?.activeProtagonistId === character.id
                      : selectedCharacterId === character.id
                    return (
                      <button
                        key={character.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`pbw-character-chip${selected ? ' is-selected' : ''}`}
                        onClick={() => setSelectedCharacterId(
                          roster?.activeProtagonistId === character.id ? null : character.id,
                        )}
                      >
                        <CharacterAvatar name={character.name} assetUrl={character.assetUrl} accent={character.colorPalette[0]} />
                        <b>{character.name}</b>
                        <small>{character.stageStatus === 'protagonist' ? '主角' : character.stageStatus === 'companion' ? '配角' : '候选'}</small>
                      </button>
                    )
                  })}
                </div>
              )}
              <p className="pbw-muted">想看以前的样子？下方历史海报里的每张都冻结着当时的角色造型。</p>
            </section>
          )}

          {/* 主题与文字:主题决定视觉风格与文字卡主题色 */}
          <section className="pbw-panel" aria-label="主题与文字">
            <span className="pbw-kicker"><Palette size={13} />主题与文字</span>
            <div className="pbw-theme-grid" role="radiogroup" aria-label="海报主题">
              {POSTER_THEMES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={themeId === item.id}
                  className={`pbw-theme-card${themeId === item.id ? ' is-selected' : ''}`}
                  onClick={() => setThemeId(item.id)}
                >
                  <i className="pbw-theme-swatch" style={{ background: item.swatch.accent }} aria-hidden="true" />
                  <b>{item.name}</b>
                </button>
              ))}
            </div>
            <label className="pbw-field">
              <span>海报标题（印在视觉卡上，{title.length}/{TITLE_LIMIT} 字）</span>
              <input
                type="text"
                value={title}
                maxLength={TITLE_LIMIT}
                aria-label="海报标题"
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="pbw-field">
              <span>练习氛围（可选，{mood.length}/{MOOD_LIMIT} 字）</span>
              <input
                type="text"
                value={mood}
                maxLength={MOOD_LIMIT}
                aria-label="练习氛围"
                placeholder="例如：安静地攻克一个小节"
                onChange={(event) => setMood(event.target.value)}
              />
            </label>
            {(copyrightHint || sanitizedNotice) && (
              <p className="pbw-copyright" role="note">{COPYRIGHT_GENERALIZE_HINT}</p>
            )}
          </section>
        </div>

        {/* 3. 操作区:生成 + 重试 + 合并保存(主按钮 ≥44px) */}
        <div className="pbw-actions-zone">
          {viewingHistoryId && (
            <p className="pbw-history-banner" role="status">
              正在查看历史海报，角色造型已冻结为当时的样子。重试会保留原主题和练习记录，另存为新的双卡。
              <button type="button" className="pbw-link" onClick={backToDraft}><X size={14} />返回新海报</button>
            </p>
          )}
          {notice && <p className="pbw-notice" role="status">{notice}</p>}
          <div className="pbw-actions">
            <button className="pbw-btn pbw-btn-primary" type="button" disabled={generating} onClick={() => void generate()}>
              <WandSparkles size={17} />{generating ? '主题插画正在生成…' : '生成双卡海报'}
            </button>
            {status === 'failed' && (
              <button className="pbw-btn pbw-btn-quiet" type="button" disabled={generating} onClick={() => void generate(bundle ?? undefined)}>
                <RotateCcw size={15} />{bundle ? '按原记录重试视觉卡' : '重试一次'}
              </button>
            )}
            {bundle && (
              <button
                className="pbw-btn pbw-btn-accent"
                type="button"
                disabled={!visualAvailable || downloading !== ''}
                onClick={() => void download('bundle', bundle)}
              >
                <Images size={15} />保存两张卡
              </button>
            )}
            {bundle && (
              <button
                className="pbw-btn pbw-btn-quiet"
                type="button"
                disabled={!visualAvailable || downloading !== ''}
                onClick={() => void share(bundle)}
              >
                <Share2 size={15} />分享海报
              </button>
            )}
          </div>
          <p className="pbw-actions-hint">生成后可分别下载两张卡；「保存两张卡」会把双卡合成一张 PNG 收藏。</p>
          {downloading && <p className="pbw-muted" role="status">正在合成 PNG…</p>}
        </div>
      </div>

      {/* 4. 历史海报:快照冻结——换主角后旧海报仍显示旧角色 */}
      <section id="poster-bundle-history" className="pbw-panel pbw-history-panel" aria-label="历史双卡海报">
        <span className="pbw-kicker"><History size={13} />历史海报{history && history.length > 0 ? `（${history.length} 张）` : ''}</span>
        {historyError && <p className="pbw-muted">暂时读取不到历史海报，稍后再来看看吧。</p>}
        {!historyError && history !== null && history.length === 0 && (
          <p className="pbw-muted">还没有双卡海报，生成第一张吧。</p>
        )}
        {!historyError && history !== null && history.length > 0 && (
          <ul className="pbw-history-list">
            {history.map((item) => (
              <li key={item.id} className="pbw-history-item" data-testid="history-item">
                <BundleHistoryThumb item={item} />
                <span className="pbw-history-meta">
                  <b>{item.theme}</b>
                  {/* 记录里的标题(旧记录回填默认标题):下载/预览这张海报时会印它 */}
                  <small className="pbw-history-title">标题：{bundleTitleOf(item) || '（无标题）'}</small>
                  <small>{formatBundleDate(item.textCardData.date, item.createdAt)}</small>
                  <small className="pbw-history-snapshot">
                    出场：{item.characterSnapshot.name}
                    {item.characterSnapshot.characterVersion ? ` · ${item.characterSnapshot.characterVersion}` : ''}
                  </small>
                  {item.status === 'failed' && <small className="pbw-history-failed">视觉素材没有画出来，可以重新生成一张新的。</small>}
                </span>
                <span className="pbw-history-actions">
                  <button type="button" className="pbw-btn pbw-btn-quiet pbw-btn-small" onClick={() => loadHistory(item)}>
                    {item.status === 'failed' ? '查看双卡' : '载入工作区'}
                  </button>
                  {item.status === 'generated' && item.visualAssetPath && (
                    <button
                      type="button"
                      className="pbw-btn pbw-btn-quiet pbw-btn-small"
                      disabled={downloading !== ''}
                      onClick={() => void download('bundle', item)}
                    >
                      <Download size={13} />下载
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  )
}

export default PosterBundleWorkspace
