/**
 * P3 上传新曲谱页(替换旧 ImportScore 的拍照流程):
 * 选图或 PDF → 预览 → 可选「Kimi 识谱」→ 校对 → 保存为新曲谱 → 可开始计时。
 *
 * 硬性规则落点:
 * - 新曲谱永远生成新 ID(服务端语义);校对/保存绝不覆盖别的谱;
 * - 原图与识谱草稿分别保存:原图走 POST /media(sourcePath=media path),草稿走 recognize/PATCH draft;
 * - PDF 谱不显示「Kimi 识谱」按钮,提示「PDF 暂不支持识谱,可上传清晰照片」;
 * - 不识谱也能直接保存(离线可用:媒体与曲谱走 outbox 补传)。
 *
 * 与 App.tsx 的循环引用(saveScoreWithHistory/buildSeededExampleScore/GuideLine/StoredScore)
 * 全部只在事件回调与渲染期使用,模块初始化阶段不触达,ESM live binding 下是安全的。
 */

import { useEffect, useRef, useState } from 'react'
import { PdfCanvas } from './PdfCanvas'
import { Camera, Check, ChevronLeft, FileMusic, Info, LockKeyhole, Play, WandSparkles } from 'lucide-react'
import { GuideLine, buildSeededExampleScore, saveScoreWithHistory, type StoredScore } from '../../App'
import { createProgress } from '../../domain/progress'
import { useProtagonistPresentation } from '../../views/shared'
import { TECHNIQUES, TECHNIQUE_BY_ID, type TechniqueId } from '../../domain/skills'
import { getAllRecords } from '../../lib/db'
import {
  SCORE_MEDIA_ACCEPT,
  SCORE_MEDIA_MAX_BYTES,
  createServerScoreForRecognition,
  mediaKindForMime,
  normalizeRecognizedDraft,
  recognizeErrorMessage,
  recognizeScore,
  uploadMedia,
  uploadMediaBestEffort,
  type RecognizedScoreDraft,
  type ScoreMediaKind,
} from '../../lib/api/scores'
import { pushNewScore, pushPatchScore } from '../../lib/api/scoreSync'
import type { ScoreDraft } from '../../lib/omr/scoreDraft'
import { blobPreviewUrl, blobToBase64, blobBytes, releaseBlobPreviewUrl, scoreContentHash } from './media'
import { ScoreProofreadPanel, type ProofreadConfirm } from './ScoreProofreadPanel'
import './scores.css'

type Stage = 'idle' | 'picked' | 'working' | 'review'

function defaultTitleFor(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim().slice(0, 40) || '我的练习曲'
}

/** 照片直存谱的本地谱面(与旧流程一致:空事件 + 诚实警告,点评以视频与老师为准)。 */
function photoDraftFor(title: string, fileName: string, size: number): ScoreDraft {
  return {
    title,
    tuning: 'standard',
    notation: 'tab',
    events: [],
    provenance: { providerId: 'manual-photo', inputHash: `photo:${fileName}:${size}` },
    warnings: ['照片直存曲谱：未做 AI 识谱，点评以上传的弹奏视频与老师观看为准。'],
  }
}

/** 识谱确认谱的本地谱面:谱面内容在服务端 draft 里,本地保留轻量占位(练习以原图为准)。 */
function recognizedLocalDraft(title: string, scoreKey: string): ScoreDraft {
  return {
    title,
    tuning: 'standard',
    notation: 'tab',
    events: [],
    provenance: { providerId: 'kimi-server-recognize', inputHash: `recognize:${scoreKey}` },
    warnings: ['Kimi 识谱草稿已确认；练习以原图为准，点评以弹奏视频与老师观看为准。'],
  }
}

/** 技巧候选 → 已知技巧 id;不识别的值原样丢弃(前端不猜测映射)。 */
function knownTechniqueIds(candidates: RecognizedScoreDraft['techniqueCandidates']): TechniqueId[] {
  if (!Array.isArray(candidates)) return []
  return candidates.filter((id): id is TechniqueId => typeof id === 'string' && id in TECHNIQUE_BY_ID)
}

/* ── 桌面右栏常驻草稿卡:数据来源只读本机曲谱记录,状态文案由真实字段推导,不编造。 ── */

/** 已保存谱的来源类型(旧谱缺省按照片对待,与练习页一致)。 */
function savedKindFor(score: StoredScore): string {
  return score.sourceKind === 'pdf' ? 'PDF 曲谱' : '照片曲谱'
}

/** 已保存谱的识谱状态:按草稿 provenance 真实推导。 */
function savedStatusFor(score: StoredScore): string {
  const provider = score.draft?.provenance?.providerId
  if (provider === 'kimi-server-recognize') return '已识谱校对'
  if (provider === 'manual-photo') return '照片直存 · 未识谱'
  if (provider === 'seeded-example') return '内置示例谱'
  return '已保存'
}

/** 保存时间展示:本地时区 Y/M/D HH:mm;解析失败返回空串(不显示时间行,不造假)。 */
function formatSavedAt(iso: string): string {
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return ''
  const date = new Date(time)
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export function ScoreUploadPage({ onPractice }: { onPractice: () => void }) {
  const protagonist = useProtagonistPresentation(createProgress())
  const [stage, setStage] = useState<Stage>('idle')
  const [file, setFile] = useState<File | undefined>()
  const [fileName, setFileName] = useState('')
  const [kind, setKind] = useState<ScoreMediaKind>('image')
  const [previewUrl, setPreviewUrl] = useState('')
  const [title, setTitle] = useState('')
  const [selectedTechniques, setSelectedTechniques] = useState<TechniqueId[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [exampleBusy, setExampleBusy] = useState(false)
  /* 识谱路径:已建到服务端的曲谱行 + 原始识别草稿(校对时只改 title/chords/beats) */
  const [rawDraft, setRawDraft] = useState<unknown>(null)
  const [recognized, setRecognized] = useState<RecognizedScoreDraft | null>(null)
  const pendingRef = useRef<{ serverScoreId: string; scoreKey: string; mediaPath: string; pageCount: number | null } | null>(null)
  const requestRef = useRef(0)
  useEffect(() => () => { requestRef.current += 1 }, [])

  /* 桌面右栏常驻草稿卡:最近保存的曲谱(历史归档优先,'current' 兜底)。
     只在 idle 阶段读取;进入 picked/working/review 后右栏改显当前会话的实时状态。 */
  const [lastScore, setLastScore] = useState<StoredScore | null>(null)
  useEffect(() => {
    if (stage !== 'idle') return
    let active = true
    void getAllRecords<StoredScore>('scores').then((records) => {
      if (!active) return
      const archives = records.filter((record) => record.id.startsWith('score:'))
      const current = records.find((record) => record.id === 'current')
      const latest = archives.length > 0
        ? archives.reduce((a, b) => (a.createdAt > b.createdAt ? a : b))
        : current ?? null
      setLastScore(latest)
    }).catch(() => { if (active) setLastScore(null) })
    return () => { active = false }
  }, [stage])

  // 预览 objectURL,随文件更换自动回收
  useEffect(() => {
    if (!file) { setPreviewUrl(''); return }
    let active = true
    let url = ''
    void blobPreviewUrl(file).then((value) => {
      url = value
      if (active) setPreviewUrl(value)
      else releaseBlobPreviewUrl(value)
    }).catch(() => { if (active) setPreviewUrl('') })
    return () => {
      active = false
      releaseBlobPreviewUrl(url)
    }
  }, [file])

  const selectFile = (picked?: File) => {
    if (!picked) return
    requestRef.current += 1
    const mediaKind = mediaKindForMime(picked.type)
    if (!mediaKind) {
      setMessage('支持 JPG、PNG、WEBP 照片或 PDF 文件，换一份试试。')
      return
    }
    if (picked.size > SCORE_MEDIA_MAX_BYTES) {
      setMessage('这个文件超过 10MB 了，请换一个小一点的。')
      return
    }
    setFile(picked)
    setFileName(picked.name)
    setKind(mediaKind)
    setTitle(defaultTitleFor(picked.name))
    setSelectedTechniques([])
    setRawDraft(null)
    setRecognized(null)
    pendingRef.current = null
    setMessage('')
    setStage('picked')
  }

  const toggleTechnique = (id: TechniqueId) => setSelectedTechniques((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])

  /* 直接保存(不识谱):离线可用——媒体与曲谱入 outbox,本地缓存立即可练。 */
  const confirmPhoto = async () => {
    if (!file || busy) return
    setBusy(true)
    const cleanTitle = title.trim() || '我的练习曲'
    try {
      const bytes = await blobBytes(file)
      const scoreKey = await scoreContentHash(cleanTitle, fileName, bytes)
      const base64 = await blobToBase64(file)
      let sourcePath = fileName
      let pageCount: number | null = null
      try {
        const outcome = await uploadMediaBestEffort({ fileName, mimeType: file.type, base64, contentHash: scoreKey })
        if (outcome.status === 'sent') {
          sourcePath = outcome.media.path
          pageCount = outcome.media.pageCount ?? null
        }
      } catch {
        // 媒体入队失败(如 IDB 不可用):保留本地文件名作 sourcePath,后续 reconcile 兜底
      }
      const record = {
        id: 'current',
        title: cleanTitle,
        sourceFileName: sourcePath,
        sourceImage: file,
        draft: photoDraftFor(cleanTitle, fileName, file.size),
        createdAt: new Date().toISOString(),
        scoreKey,
        sourceKind: kind,
        pageCount,
        detectedTechniqueIds: selectedTechniques,
        verifiableTechniqueIds: [],
        reviewHistory: [],
        confirmedFingerings: {},
      } satisfies StoredScore
      try {
        await saveScoreWithHistory(record)
      } catch {
        setMessage('练习曲目未能保存到本机，请释放存储空间后重试。')
        return
      }
      // 先完成上云/入队及 current 回写,再进入练习页读取 current,避免新谱仍在
      // outbox 时被 PracticeHub 的并发 reconcile 覆盖成旧谱。
      await pushNewScore(record)
      setMessage('已保存曲谱，正在打开练习')
      onPractice()
    } finally {
      setBusy(false)
    }
  }

  /* Kimi 识谱(仅照片):先直发媒体 + 建服务端曲谱行,再 recognize;任一步离线即提示并回到预览。 */
  const runRecognize = async () => {
    if (!file || kind !== 'image' || busy) return
    const requestId = ++requestRef.current
    setBusy(true)
    setStage('working')
    setMessage('')
    const cleanTitle = title.trim() || '我的练习曲'
    try {
      const bytes = await blobBytes(file)
      const scoreKey = await scoreContentHash(cleanTitle, fileName, bytes)
      const base64 = await blobToBase64(file)
      const media = await uploadMedia({ fileName, mimeType: file.type, base64 }, { idempotencyKey: `media:${scoreKey}` })
      const serverScore = await createServerScoreForRecognition({
        title: cleanTitle,
        scoreKey,
        sourcePath: media.path,
        sourceKind: 'image',
        pageCount: media.pageCount ?? null,
      })
      const updated = await recognizeScore(serverScore.id)
      if (requestId !== requestRef.current) return
      pendingRef.current = { serverScoreId: serverScore.id, scoreKey, mediaPath: media.path, pageCount: media.pageCount ?? null }
      setRawDraft(updated.draft ?? null)
      setRecognized(normalizeRecognizedDraft(updated.draft))
      setStage('review')
    } catch (error) {
      if (requestId !== requestRef.current) return
      setMessage(recognizeErrorMessage(error))
      setStage('picked')
    } finally {
      if (requestId === requestRef.current) setBusy(false)
    }
  }

  /* 校对确认:PATCH { title, draft:{...status:'confirmed'} } + 写本地缓存;绝不覆盖别的谱。 */
  const confirmProofread = async (edits: ProofreadConfirm) => {
    const pending = pendingRef.current
    if (!file || !pending || !recognized || busy) return
    setBusy(true)
    try {
      const raw = rawDraft && typeof rawDraft === 'object' && !Array.isArray(rawDraft) ? rawDraft as Record<string, unknown> : {}
      const finalDraft = {
        ...raw,
        status: 'confirmed',
        ...(edits.chords !== undefined ? { chords: edits.chords } : {}),
        ...(edits.beats !== undefined ? { beats: edits.beats } : {}),
      }
      const record = {
        id: 'current',
        title: edits.title,
        sourceFileName: pending.mediaPath,
        sourceImage: file,
        draft: recognizedLocalDraft(edits.title, pending.scoreKey),
        recognition: finalDraft,
        createdAt: new Date().toISOString(),
        scoreKey: pending.scoreKey,
        serverId: pending.serverScoreId,
        sourceKind: kind,
        pageCount: pending.pageCount,
        detectedTechniqueIds: knownTechniqueIds(recognized.techniqueCandidates),
        verifiableTechniqueIds: [],
        reviewHistory: [],
        confirmedFingerings: {},
      } satisfies StoredScore
      try {
        await saveScoreWithHistory(record)
      } catch {
        setMessage('练习曲目未能保存到本机，请释放存储空间后重试。')
        return
      }
      await pushPatchScore(record, { title: edits.title, draft: finalDraft })
      setMessage('已保存曲谱，正在打开练习')
      onPractice()
    } finally {
      setBusy(false)
    }
  }

  const selectBuiltInExample = async () => {
    if (exampleBusy) return
    setExampleBusy(true)
    setMessage('正在打开内置示例…')
    try {
      const record = await buildSeededExampleScore()
      await saveScoreWithHistory(record)
      await pushNewScore(record)
      onPractice()
    } catch {
      setMessage('内置示例暂时打不开，请稍后重试。')
      setExampleBusy(false)
    }
  }

  return <main className="page import-page" data-stage={stage}>
    {/* 返回练习(对照原型顶部「‹ 返回练习」) */}
    <button type="button" className="txp-back" onClick={onPractice}><ChevronLeft size={16} aria-hidden="true" />返回练习</button>
    <section className="page-title txp-hero">
      <div className="txp-hero-copy">
        <p>上传新曲谱</p>
        <h1>拍下你的曲谱</h1>
        <span>照片或 PDF 都可以：保存后放大看着练；照片还能请小伙伴帮忙识谱校对。</span>
      </div>
      <div className="txp-hero-art" aria-hidden="true">
        <img src={protagonist.asset} alt="" decoding="async" />
      </div>
    </section>
    <GuideLine role="coach">把曲谱拍清楚一点，我就能看得更准哦。不想识谱也没关系，直接保存就能开始练！</GuideLine>

    {/* 步骤条:原图 → 确认识谱 → 校对保存(手机端步骤式流程的进度提示) */}
    <ol className="txp-steps" aria-label="上传识谱步骤">
      {['上传原图', '确认识谱', '校对保存'].map((label, index) => {
        const stepIndex = stage === 'idle' ? 0 : stage === 'picked' || stage === 'working' ? 1 : 2
        return <li key={label} className={index < stepIndex ? 'is-done' : index === stepIndex ? 'is-current' : ''} aria-current={index === stepIndex ? 'step' : undefined}><i aria-hidden="true">{index + 1}</i>{label}</li>
      })}
    </ol>

    {/* 桌面双栏:左主流程(上传/示例/草稿) + 右栏常驻草稿卡(≥1024px,参考 练吉他-上传曲谱与识谱-桌面);
        窄屏两栏 display:contents 退化为原单列流程,右栏隐藏 */}
    <div className="txp-columns">
      <div className="txp-main">
    <section className="import-grid">
      <label className="drop-zone">
        <input aria-label="上传曲谱照片或 PDF" type="file" accept={SCORE_MEDIA_ACCEPT} onChange={(event) => { selectFile(event.target.files?.[0]); event.target.value = '' }} />
        <i className="txp-drop-icon" aria-hidden="true"><Camera size={28} strokeWidth={2.1} /></i>
        <h2>上传曲谱照片或 PDF</h2>
        <p>支持 JPG、PNG、WEBP 照片或 PDF · 单文件不超过 10 MB</p>
        <b>选择文件</b>
      </label>
      <section className="txp-recognition-card" aria-label="识谱结果草稿">
        <header className="txp-recognition-head">
          <span><FileMusic size={22} aria-hidden="true" /><b>识谱结果</b><em>草稿</em></span>
          {stage !== 'idle' && <span className="txp-recognition-live">{stage === 'working' ? '正在识谱' : stage === 'review' ? '待校对' : kind === 'pdf' ? 'PDF 可直接保存' : '等待识谱'}</span>}
        </header>
        {stage === 'idle' ? <div className="txp-recognition-empty">
          <WandSparkles size={34} aria-hidden="true" />
          <b>还没有识谱草稿</b>
          <p>上传清晰的曲谱照片后，选择「Kimi 识谱」即可在这里查看并校对真实的识谱结果。</p>
        </div> : <div className="txp-recognition-waiting">
          <FileMusic size={30} aria-hidden="true" />
          <b>{title.trim() || fileName || '未命名曲谱'}</b>
          <p>{stage === 'working' ? '正在读取原谱，完成后请逐项校对。' : stage === 'review' ? '识谱草稿已生成，请在下方校对保存。' : kind === 'pdf' ? 'PDF 无需识谱，可在下方确认曲名后保存。' : '原谱已准备好；你可以直接保存，或选择 Kimi 识谱。'}</p>
        </div>}
      </section>
    </section>
    {stage === 'idle' && message && <p className="inline-error" role="alert">{message}</p>}

    {stage === 'picked' && file && <section className="draft-card">
      <div className="draft-status"><Check size={20} /><div><b>{kind === 'pdf' ? 'PDF 已就绪，确认曲名' : '照片已就绪，确认曲名与技巧'}</b><span>{fileName}</span></div></div>
      <div className="score-review-workspace">
        <div className="source-score-image">
          <p className="txp-preview-label">原谱预览</p>
          {previewUrl && kind === 'image' && <img src={previewUrl} alt={`${fileName} 曲谱照片预览`} />}
          {previewUrl && kind === 'pdf' && <PdfCanvas title={`${fileName} PDF 预览`} src={previewUrl} className="score-upload-pdf-preview" />}
        </div>
        <div className="photo-score-form">
          <label className="photo-score-title"><span>曲目名称</span><input type="text" value={title} maxLength={40} onChange={(event) => setTitle(event.target.value)} placeholder="例如：欢乐颂" /></label>
          {kind === 'image' && <div className="photo-score-techniques"><span>这首曲子练哪些技巧？（可多选，老师也会在技能树看到）</span>
            <div className="photo-score-technique-grid">{TECHNIQUES.map((technique, index) => <label key={technique.id} className={`photo-score-technique tone-${index % 6}${selectedTechniques.includes(technique.id) ? ' is-on' : ''}`}>
              <input type="checkbox" checked={selectedTechniques.includes(technique.id)} onChange={() => toggleTechnique(technique.id)} />
              <i className="txp-chip-check" aria-hidden="true"><Check size={11} strokeWidth={3.5} /></i>
              <b>{technique.name}</b><small>{technique.description}</small>
            </label>)}</div>
          </div>}
          <button className="primary" type="button" disabled={busy} onClick={() => void confirmPhoto()}><Check size={16} />保存曲谱，去练习</button>
          {kind === 'image'
            ? <button type="button" className="quiet" disabled={busy} onClick={() => void runRecognize()}><WandSparkles size={15} />Kimi 识谱（可选）</button>
            : <p className="score-upload-pdf-hint">PDF 暂不支持识谱，可上传清晰照片。</p>}
          {message && <p className="inline-error" role="alert">{message}</p>}
        </div>
      </div>
    </section>}

    {/* 识别中(Wave 4:与预览/校对共用同一骨架——左原谱预览 + 右状态面板,五态布局一致) */}
    {stage === 'working' && <section className="draft-card">
      <div className="draft-status"><WandSparkles size={20} /><div><b>小伙伴正在读谱…</b><span>{fileName}</span></div><i className="loader" /></div>
      <div className="score-review-workspace">
        <div className="source-score-image"><p className="txp-preview-label">原谱预览</p>{previewUrl && <img src={previewUrl} alt={`${fileName} 曲谱照片预览`} />}</div>
        <div className="recognized-notation-card txp-working-panel">
          <p className="txp-preview-label">识别谱面摘要</p>
          <div className="txp-working-status"><i className="loader" aria-hidden="true" /><b>正在读取原谱</b><p>识谱完成后请逐项校对；认不出的内容会标「待确认」，不会替你猜。</p></div>
        </div>
      </div>
    </section>}

    {stage === 'review' && recognized && file && <section className="draft-card">
      <div className="draft-status"><WandSparkles size={20} /><div><b>识谱草稿出来啦，检查一下再保存</b><span>{fileName}</span></div><i className="txp-draft-tag">请校对后保存</i></div>
      {/* 三栏(桌面):左原图 | 中识别谱面摘要 | 右事件校对;手机端自上而下步骤式排列。
          摘要只展示识别结果的真实字段;低置信度黄色标记,不确定一律「待确认」,不静默猜测。 */}
      <div className="score-review-workspace with-notation">
        <div className="source-score-image"><p className="txp-preview-label">原谱预览</p>{previewUrl && <img src={previewUrl} alt={`${fileName} 原始乐谱`} />}</div>
        <div className="recognized-notation-card">
          <p className="txp-preview-label">识别谱面摘要</p>
          <dl>
            <div><dt>拍号</dt><dd className={recognized.beats === 'unknown' || recognized.beats === null || recognized.needsReview.includes('beats') ? 'is-pending' : ''}>{typeof recognized.beats === 'number' ? `${recognized.beats} 拍 / 小节` : '待确认'}</dd></div>
            <div><dt>小节数</dt><dd className={recognized.measures === 'unknown' || recognized.measures === null ? 'is-pending' : ''}>{typeof recognized.measures === 'number' ? `${recognized.measures} 小节` : '待确认'}</dd></div>
            <div><dt>六线谱</dt><dd className={recognized.tabEvents === 'unknown' || recognized.tabEvents === null ? 'is-pending' : ''}>{Array.isArray(recognized.tabEvents) ? `共 ${recognized.tabEvents.length} 个事件` : '待确认'}</dd></div>
            <div><dt>简谱</dt><dd className={recognized.jianpu === 'unknown' || recognized.jianpu === null ? 'is-pending' : ''}>{typeof recognized.jianpu === 'string' && recognized.jianpu ? recognized.jianpu : '待确认'}</dd></div>
          </dl>
          <p className="recognized-notation-hint">黄色 = 低置信度或不确定，请在右侧逐条校对后再保存；认不出的内容不会替你猜。</p>
        </div>
        <div>
          <ScoreProofreadPanel draft={recognized} busy={busy} onConfirm={(edits) => void confirmProofread(edits)} />
          {message && <p className="inline-error" role="alert">{message}</p>}
        </div>
      </div>
    </section>}
    <p className="txp-upload-tips"><Info size={17} aria-hidden="true" /><span><b>PDF 文件可直接保存，无需识谱。</b>识谱请使用清晰、光线充足的照片，避免手写模糊。</span></p>
    <article className="import-note"><LockKeyhole size={21} /><div><h3>曲谱只留在你的账号里</h3><p>原图保存在你的账号与这台设备上，练习页可以放大查看；不会上传你的练习音频。Kimi 识谱是可选项，不做也能正常练习。</p></div></article>

    <section className="example-score-card">
      <div>
        <p className="tiny-tag">内置示例乐谱</p>
        <h2>Beethoven · 欢乐颂</h2>
        <span>17 小节 · ♩=120 · 可直接开始练习</span>
        <p>这是没有上传原谱时的练习示例；上传照片或 PDF 后，练习页会优先显示你的原始曲谱。</p>
        <button className="primary" disabled={exampleBusy} onClick={() => void selectBuiltInExample()}><Play size={16} fill="currentColor" />{exampleBusy ? '正在打开示例…' : '用此曲开始练习'}</button>
      </div>
    </section>
      </div>
      {/* 右栏常驻草稿卡(桌面):进行中显示当前会话实时状态;空闲显示最近保存的曲谱;
          本机没有任何曲谱时显示空态提示。状态全部由真实记录推导,不编造。 */}
      <aside className="txp-rail" aria-label="最近草稿与上传状态">
        <section className="txp-rail-card">
          <h2><FileMusic size={17} aria-hidden="true" />最近草稿</h2>
          {stage !== 'idle' ? <div className="txp-rail-status">
            <b>{title.trim() || fileName || '未命名曲谱'}</b>
            <span className="txp-rail-pill is-live">{stage === 'working' ? '小伙伴正在识谱…' : stage === 'review' ? '识谱草稿待校对' : kind === 'pdf' ? 'PDF 已选好，待保存' : '照片已选好，待保存'}</span>
            {fileName && <small>{fileName}</small>}
          </div> : lastScore ? <div className="txp-rail-status">
            <b>{lastScore.title}</b>
            <span className="txp-rail-pill">{savedKindFor(lastScore)} · {savedStatusFor(lastScore)}</span>
            {formatSavedAt(lastScore.createdAt) && <small>上次保存 {formatSavedAt(lastScore.createdAt)}</small>}
            <button type="button" className="txp-rail-go" onClick={onPractice}>去练习</button>
          </div> : <div className="txp-rail-empty">
            <FileMusic size={26} aria-hidden="true" />
            <b>还没有上传过曲谱</b>
            <p>拍一张照片或上传 PDF，保存后最近草稿会出现在这里。</p>
          </div>}
        </section>
      </aside>
    </div>
  </main>
}
