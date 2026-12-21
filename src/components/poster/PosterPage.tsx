/**
 * P14 海报页:练习摘要 → 选主题 → (可选)上传照片 → (可选)特别要求 →
 * 历史单卡海报兼容页：服务端素材 → 前端 canvas 叠加照片/标题/评语 → 输出 PNG。
 *
 * 边界红线(计划 P14):
 * - 照片只有用户主动上传才使用,且只在本机 canvas 短暂合成,绝不上传服务端;
 * - MiniMax Key 永不进前端:generate 是同源服务端接口,本文件不接触任何 Key;
 * - 版权:用户输入命中受保护角色名时不阻断,只提示「会画成原创的样子」,
 *   真正的泛化剔除在服务端完成(响应 sanitized=true 时再补一次提示);
 * - 无 Key 环境:服务端 502 + code,页面诚实显示「海报服务暂时不可用」,不伪造素材。
 */

import { useEffect, useRef, useState } from 'react'
import { Download, ImagePlus, RotateCcw, Share2, Sparkles, Trash2, WandSparkles } from 'lucide-react'
import type { Progress } from '../../domain/progress'
import { getEquippedItems } from '../../domain/progress'
import { currentSessionUsername } from '../../domain/accounts'
import { getAllRecords, getRecord } from '../../lib/db'
import { unsavedElapsedSeconds } from '../../lib/practiceTimer'
import { ApiError } from '../../lib/api/client'
import {
  COPYRIGHT_GENERALIZE_HINT,
  hitsProtectedName,
  POSTER_THEMES,
  posterThemeById,
  posterThemePalette,
} from '../../lib/poster/posterThemes'
import { buildPosterBrief, POSTER_NO_SCORE_LABEL } from '../../lib/poster/posterSummary'
import {
  fetchPosterAsset,
  generatePoster,
  listPosters,
  posterAssetUrl,
  type PosterRecord,
} from '../../lib/poster/posterApi'
import { composePosterPng, posterPngFileName } from '../../lib/poster/compose'
import { useProtagonistPresentation } from '../../views/shared'

const SPECIAL_REQUEST_LIMIT = 200
const TITLE_LIMIT = 60
const COMMENT_LIMIT = 500
const PHOTO_MAX_BYTES = 10 * 1024 * 1024

type SessionRecordLite = { id: string; sessionId?: string; date?: string; seconds?: number }

/** 与 App.tsx 同一口径:今日已保存秒数(按 sessionId 去重)。 */
function sumTodaySessionSeconds(records: SessionRecordLite[], today: string): number {
  const seen = new Set<string>()
  let sum = 0
  for (const record of records) {
    if (record.date !== today || typeof record.seconds !== 'number') continue
    const key = record.sessionId ? `${record.sessionId}:${record.date}` : record.id
    if (seen.has(key)) continue
    seen.add(key)
    sum += record.seconds
  }
  return sum
}

function todayInShanghai(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
}

function formatDateWithWeekday(date: string): string {
  const [year, month, day] = date.split('-')
  const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'long', timeZone: 'Asia/Shanghai' }).format(new Date(`${date}T12:00:00+08:00`))
  return `${year}年${Number(month)}月${Number(day)}日 ${weekday}`
}

async function blobPreviewUrl(blob: Blob): Promise<string> {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') return URL.createObjectURL(blob)
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图片预览失败'))
    reader.onerror = () => reject(reader.error ?? new Error('图片预览失败'))
    reader.readAsDataURL(blob)
  })
}

function releaseBlobPreviewUrl(url: string): void {
  if (!url.startsWith('blob:')) return
  URL.revokeObjectURL?.(url)
}

type GenerationStatus = 'idle' | 'generating' | 'ready' | 'error'

export function PosterPage({ progress, presetTheme, today: todayProp, onBack }: { progress: Progress; presetTheme?: string; today?: string; onBack?: () => void }) {
  const today = todayProp ?? todayInShanghai()
  const preset = presetTheme?.trim() ?? ''

  /* ── 今日练习摘要数据(idb,失败一律降级为「暂无」,不阻断页面) ── */
  const [todayMinutes, setTodayMinutes] = useState<number | null>(null)
  const [dailyBest, setDailyBest] = useState<{ score: number; summary?: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    const username = currentSessionUsername() ?? 'guest'
    void getAllRecords<SessionRecordLite>('sessions').then((records) => {
      if (cancelled) return
      const seconds = sumTodaySessionSeconds(records, today) + unsavedElapsedSeconds(username)
      setTodayMinutes(Math.floor(seconds / 60))
    }).catch(() => { if (!cancelled) setTodayMinutes(null) })
    void getRecord<{ id: string; score: number; summary?: string }>('settings', `daily-best-${today}`)
      .then((saved) => { if (!cancelled) setDailyBest(saved ?? null) })
      .catch(() => { if (!cancelled) setDailyBest(null) })
    return () => { cancelled = true }
  }, [today])

  const brief = buildPosterBrief({
    todayMinutes,
    streak: progress.streak,
    bestScore: dailyBest?.score ?? null,
    aiSummary: dailyBest?.summary ?? null,
  })

  /* ── 可编辑文案(默认值来自摘要;用户改过后不再被数据回填覆盖) ── */
  const [title, setTitle] = useState(brief.title)
  const [comment, setComment] = useState(brief.comment)
  const dirtyRef = useRef({ title: false, comment: false })
  useEffect(() => {
    if (!dirtyRef.current.title) setTitle(brief.title)
    if (!dirtyRef.current.comment) setComment(brief.comment)
  }, [brief.title, brief.comment])

  /* ── 主题:P13 演出预选 > 13 主题卡片 ── */
  const [themeId, setThemeId] = useState<string>(POSTER_THEMES[0].id)
  const [usePreset, setUsePreset] = useState(Boolean(preset))
  useEffect(() => { if (preset) setUsePreset(true) }, [preset])
  const themeValue = usePreset && preset ? preset : themeId
  const themeDisplayName = usePreset && preset ? preset : (posterThemeById(themeId)?.name ?? themeId)

  /* ── 照片(主动上传才使用;本机短暂使用,不上传) ── */
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null)
  const [photoError, setPhotoError] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const pickPhoto = (file: File | undefined) => {
    setPhotoError('')
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setPhotoError('这张照片的格式不支持，换一张 PNG 或 JPG 吧')
      return
    }
    if (file.size > PHOTO_MAX_BYTES) {
      setPhotoError('这张照片太大了，换一张 10MB 以内的吧')
      return
    }
    setPhoto((previous) => {
      if (previous) releaseBlobPreviewUrl(previous.url)
      return { blob: file, url: URL.createObjectURL(file) }
    })
  }
  const clearPhoto = () => {
    setPhoto((previous) => {
      if (previous) releaseBlobPreviewUrl(previous.url)
      return null
    })
    if (fileInputRef.current) fileInputRef.current.value = ''
  }
  useEffect(() => () => { if (photo) releaseBlobPreviewUrl(photo.url) }, [photo])

  /* ── 特别要求与版权提示(命中不阻断;服务端做真正的泛化) ── */
  const [specialRequest, setSpecialRequest] = useState('')
  const [sanitizedNotice, setSanitizedNotice] = useState(false)
  const copyrightHint = sanitizedNotice || hitsProtectedName(specialRequest) || hitsProtectedName(comment) || hitsProtectedName(title)

  /* ── 生成与合成 ── */
  const [status, setStatus] = useState<GenerationStatus>('idle')
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ url: string; blob: Blob } | null>(null)
  const [notice, setNotice] = useState('')
  const generationRef = useRef(0)
  useEffect(() => () => { if (result) releaseBlobPreviewUrl(result.url) }, [result])

  /* ── 历史海报 ── */
  const [posters, setPosters] = useState<PosterRecord[] | null>(null)
  const [historyError, setHistoryError] = useState(false)
  const refreshHistory = async () => {
    try {
      const rows = await listPosters()
      setPosters(rows)
      setHistoryError(false)
    } catch {
      setHistoryError(true)
    }
  }
  useEffect(() => { void refreshHistory() }, [])
  const [redownloadingId, setRedownloadingId] = useState('')

  const equipped = getEquippedItems(progress)
  const frameStyle = equipped.includes('poster-star') ? 'star' as const : equipped.includes('poster-rainbow') ? 'rainbow' as const : null
  /* 海报上的主角形象:统一展示层(计划 §5)——只有用户已确认(approved)的形象才会画进海报 */
  const protagonist = useProtagonistPresentation(progress)
  const avatarUrl = protagonist.asset ?? null

  /** 合成 PNG:取回服务端历史 SVG 或 MiniMax 位图,叠加照片/标题/评语/日期。 */
  const composeResult = async (poster: PosterRecord, photoBlob: Blob | null): Promise<Blob> => {
    if (!poster.assetPath) throw new Error('海报装饰素材缺失')
    const decoration = await fetchPosterAsset(poster.assetPath)
    return composePosterPng({
      decoration,
      palette: posterThemePalette(poster.theme),
      title: poster.title,
      themeName: posterThemeById(poster.theme)?.name ?? poster.theme,
      comment: poster.comment,
      dateLabel: formatDateWithWeekday(today),
      photo: photoBlob,
      avatarUrl,
      frameStyle,
    })
  }

  const generate = async () => {
    const generationId = ++generationRef.current
    setStatus('generating')
    setError('')
    setNotice('')
    setSanitizedNotice(false)
    setResult((previous) => { if (previous) releaseBlobPreviewUrl(previous.url); return null })
    try {
      const outcome = await generatePoster({
        theme: themeValue,
        title: title.trim() || brief.title,
        comment: comment.trim() || brief.comment,
        ...(specialRequest.trim() ? { specialRequest: specialRequest.trim() } : {}),
      })
      if (generationId !== generationRef.current) return
      if (!outcome.ok) {
        /* 失败:按服务端 code 诚实区分「服务不可用」与「这次没画出来」,均可换新幂等键重试 */
        setStatus('error')
        setError(outcome.code === 'KIMI_UNAVAILABLE'
          ? '海报服务暂时不可用：图片服务未配置或暂时连不上，请稍后再试。'
          : outcome.code === 'KIMI_RATE_LIMIT'
            ? '海报服务有点忙，稍等一会儿再试一次吧。'
            : `这次海报没有生成成功（${outcome.code ?? '未知原因'}），可以再试一次。`)
        if (outcome.sanitized) setSanitizedNotice(true)
        void refreshHistory()
        return
      }
      if (outcome.sanitized) setSanitizedNotice(true)
      const composed = await composeResult(outcome.poster, photo?.blob ?? null)
      if (generationId !== generationRef.current) return
      const url = await blobPreviewUrl(composed)
      if (generationId !== generationRef.current) {
        releaseBlobPreviewUrl(url)
        return
      }
      setResult({ url, blob: composed })
      setStatus('ready')
      void refreshHistory()
    } catch (cause) {
      if (generationId !== generationRef.current) return
      setStatus('error')
      setError(cause instanceof ApiError && cause.status === 0
        ? '网络好像断开了，检查一下网络再试一次吧。'
        : '这次海报没有生成成功，可以再试一次。')
    }
  }

  /* ── 保存 / 分享 ── */
  const downloadBlob = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = fileName
    anchor.click()
    window.setTimeout(() => releaseBlobPreviewUrl(url), 10_000)
  }

  const saveResult = () => {
    if (!result) return
    downloadBlob(result.blob, posterPngFileName(today))
  }

  const shareResult = async () => {
    if (!result) return
    const file = new File([result.blob], posterPngFileName(today), { type: 'image/png' })
    const navigatorWithShare = navigator as Navigator & { canShare?: (data: ShareData) => boolean; share?: (data: ShareData) => Promise<void> }
    try {
      if (typeof navigatorWithShare.canShare === 'function' && typeof navigatorWithShare.share === 'function'
        && navigatorWithShare.canShare({ files: [file] })) {
        await navigatorWithShare.share({ files: [file], title: title || brief.title })
        return
      }
    } catch (shareError) {
      if (shareError instanceof DOMException && shareError.name === 'AbortError') return
    }
    /* 没有系统分享:退化为下载,并诚实说明 */
    saveResult()
    setNotice('这台设备不支持直接分享，海报已保存下来，可以到相册里分享啦')
  }

  /** 历史海报重新下载:原始照片不在服务端(隐私边界),用主角形象占位重新合成。 */
  const redownload = async (poster: PosterRecord) => {
    setRedownloadingId(poster.id)
    setNotice('')
    try {
      const blob = await composeResult(poster, null)
      downloadBlob(blob, posterPngFileName(poster.createdAt.slice(0, 10) || today))
    } catch {
      setNotice('这张海报的装饰素材暂时取不回来，稍后再试吧')
    } finally {
      setRedownloadingId('')
    }
  }

  const generating = status === 'generating'

  return <main className="page poster-page">
    {onBack && <button type="button" className="sd-btn sd-btn-quiet" onClick={onBack}>返回双卡工作区</button>}
    <section className="page-title">
      <p>海报分享</p>
      <h1>把今天的练习，做成一张海报</h1>
      <span>这里保存旧版单卡海报的背景与文案。旧照片未上传保存，因此重新下载时无法还原当时的照片；已下载的完整成品可在原设备相册查找。新作品请使用双卡工作区。{frameStyle === 'star' ? '已装备星光海报边框。' : frameStyle === 'rainbow' ? '已装备彩虹海报边框。' : ''}</span>
    </section>

    {/* 1. 今日练习摘要:评语区文案的默认值来源 */}
    <section className="sd-panel poster-summary" aria-label="今日练习摘要">
      <span className="section-kicker"><Sparkles size={13} />今日练习摘要</span>
      <div className="poster-summary-stats">
        <p><small>今日已练</small><b>{brief.minutesLine}</b></p>
        <p><small>连续打卡</small><b>{progress.streak} 天</b></p>
        <p><small>今日评分</small><b>{dailyBest ? brief.scoreLine : POSTER_NO_SCORE_LABEL}</b></p>
      </div>
      <label className="poster-field"><span>海报标题</span>
        <input type="text" value={title} maxLength={TITLE_LIMIT} aria-label="海报标题"
          onChange={(event) => { dirtyRef.current.title = true; setTitle(event.target.value) }} />
      </label>
      <label className="poster-field"><span>评语摘要（会印在海报上，可以改）</span>
        <textarea value={comment} maxLength={COMMENT_LIMIT} rows={2} aria-label="评语摘要"
          onChange={(event) => { dirtyRef.current.comment = true; setComment(event.target.value) }} />
      </label>
    </section>

    {/* 2. 主题选择:13 个方向 + P13 演出预选 */}
    <section className="sd-panel" aria-label="选择海报主题">
      <span className="section-kicker">选择主题</span>
      <div className="poster-theme-grid" role="radiogroup" aria-label="海报主题">
        {preset && <button type="button" role="radio" aria-checked={usePreset}
          className={`poster-theme-card is-preset${usePreset ? ' is-selected' : ''}`}
          onClick={() => setUsePreset(true)}>
          <i className="poster-theme-swatch poster-theme-swatch-preset" aria-hidden="true" />
          <b>{preset}</b><small>演出预选主题</small>
        </button>}
        {POSTER_THEMES.map((theme) => <button key={theme.id} type="button" role="radio"
          aria-checked={!usePreset && themeId === theme.id}
          className={`poster-theme-card${!usePreset && themeId === theme.id ? ' is-selected' : ''}`}
          onClick={() => { setUsePreset(false); setThemeId(theme.id) }}>
          <i className="poster-theme-swatch" style={{ background: theme.swatch.accent }} aria-hidden="true" />
          <b>{theme.name}</b><small>{theme.tagline}</small>
        </button>)}
      </div>
    </section>

    {/* 3. 照片:主动上传才使用;不上传则主角形象占位 */}
    <section className="sd-panel" aria-label="上传照片">
      <span className="section-kicker">照片（可选）</span>
      <p className="poster-photo-note">放一张练琴照片，海报会更好看。原始照片只在这台设备上短暂使用，不会上传。不上传也没关系，海报会用你的主角形象占位。</p>
      <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" className="poster-photo-input" aria-label="选择照片"
        onChange={(event) => pickPhoto(event.target.files?.[0])} />
      {photo
        ? <div className="poster-photo-preview">
            <img src={photo.url} alt="已上传的练琴照片预览" />
            <button type="button" className="sd-btn sd-btn-quiet" onClick={clearPhoto}><Trash2 size={14} />删除重选</button>
          </div>
        : <button type="button" className="sd-btn sd-btn-primary poster-photo-pick" onClick={() => fileInputRef.current?.click()}>
            <ImagePlus size={15} />上传我的照片
          </button>}
      {photoError && <p className="inline-error" role="alert">{photoError}</p>}
    </section>

    {/* 4. 特别要求:可选,版权命中只提示不阻断 */}
    <section className="sd-panel" aria-label="特别要求">
      <span className="section-kicker">特别要求（可选）</span>
      <label className="poster-field"><span>海报特别要求（{specialRequest.length}/{SPECIAL_REQUEST_LIMIT} 字）</span>
        <textarea value={specialRequest} maxLength={SPECIAL_REQUEST_LIMIT} rows={2}
          placeholder="例如：想要更多星星和彩虹的颜色"
          onChange={(event) => setSpecialRequest(event.target.value)} />
      </label>
      {copyrightHint && <p className="poster-copyright-hint" role="note">{COPYRIGHT_GENERALIZE_HINT}</p>}
    </section>

    {/* 5. 生成:不阻塞页面;失败显示原因 + 重试 */}
    <section className="sd-panel poster-generate" aria-label="生成海报">
      <button className="primary wide" type="button" disabled={generating} onClick={() => void generate()}>
        <WandSparkles size={17} />{generating ? '正在生成历史兼容海报…' : '生成单卡兼容海报'}
      </button>
      {generating && <p className="poster-generate-note">画装饰需要一点时间；可以离开这页去做别的，画好的海报会出现在下方「历史海报」里。</p>}
      {status === 'error' && <>
        <p className="inline-error" role="alert">{error}</p>
        <button className="quiet wide" type="button" onClick={() => void generate()}><RotateCcw size={15} />重试一次</button>
      </>}
      {notice && <p className="poster-notice" role="status">{notice}</p>}
      {status === 'ready' && result && <div className="poster-result">
        <img src={result.url} alt={`${themeDisplayName}主题练习海报`} />
        <div className="poster-result-actions">
          <button type="button" className="sd-btn sd-btn-primary" onClick={saveResult}><Download size={15} />保存到相册</button>
          <button type="button" className="sd-btn sd-btn-quiet" onClick={() => void shareResult()}><Share2 size={15} />分享</button>
        </div>
      </div>}
    </section>

    {/* 6. 历史海报:缩略展示,可重新下载 PNG(原始照片不在服务端,占位重新合成) */}
    <section className="sd-panel" aria-label="历史海报">
      <span className="section-kicker">历史海报</span>
      {historyError && <p className="poster-history-empty">暂时读取不到历史海报，稍后再来看看吧。</p>}
      {!historyError && posters !== null && posters.length === 0 && <p className="poster-history-empty">还没有海报，生成第一张吧。</p>}
      {!historyError && posters !== null && posters.length > 0 && <ul className="poster-history-list">
        {posters.map((poster) => <li key={poster.id} className="poster-history-item">
          {poster.status === 'generated' && poster.assetPath
            ? <img className="poster-history-thumb" src={posterAssetUrl(poster.assetPath)} alt={`${poster.title}海报装饰`} loading="lazy" />
            : <span className="poster-history-thumb is-failed" aria-hidden="true">!</span>}
          <span className="poster-history-meta">
            <b>{poster.title}</b>
            <small>{posterThemeById(poster.theme)?.name ?? poster.theme} · {poster.createdAt.slice(0, 10)}</small>
            {poster.status === 'failed' && <small className="poster-history-failed">没有生成成功：{poster.errorMessage ?? '未知原因'}</small>}
          </span>
          {poster.status === 'generated' && poster.assetPath && <button type="button" className="sd-btn sd-btn-quiet"
            disabled={redownloadingId === poster.id} onClick={() => void redownload(poster)}>
            <Download size={14} />{redownloadingId === poster.id ? '合成中…' : '下载 PNG'}
          </button>}
        </li>)}
      </ul>}
    </section>
  </main>
}
