/**
 * P13「章节故事」:每 7 次打卡解锁一章,内容围绕用户自己的主角与配角。
 * - ChapterInteractionDialog:完成练习后触发的 3–8 秒角色互动——逐句气泡轮播,
 *   可点跳过;reduced-motion 下一次性静态展示,不播放轮播;
 * - StoryChaptersDialog:首页/探险页「故事章节」入口,可重播已解锁章节,
 *   并诚实提示下一章还差几次打卡。
 * 台词由 App 用域内预写模板生成(PACK_SPEAKERS 角色与语气),不接 AI。
 */

import { BookOpen, ChevronLeft, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { AppDialog } from './AppDialog'
import { usePracticeToolsText, practiceToolsEnglish } from '../i18n/practiceToolsResources'
import type { ChapterLineCopy } from '../domain/engagement'
import './StoryChapters.css'

export type ChapterBubble = { name: string; asset: string; text: string; copy?: ChapterLineCopy }
export type ChapterScript = { chapter: number; lines: ChapterBubble[] }

function ChapterLineText({ line }: { line: ChapterBubble }) {
  const s = usePracticeToolsText()
  // Never parse rendered dialogue: custom names and untagged stories stay raw.
  return line.copy && /^chapter-[1-4]-[1-3]$/.test(line.copy.templateId) && Object.hasOwn(practiceToolsEnglish, line.copy.templateId)
    ? s(line.copy.templateId, line.copy.values)
    : line.text
}

/* 逐句轮播间隔:2–4 句 × 1.8s ≈ 3.6–7.2 秒,落在 3–8 秒互动区间。 */
const LINE_MS = 1800

function usePrefersReducedMotion(): boolean {
  const [reduced] = useState(() => {
    try { return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches }
    catch { return false }
  })
  return reduced
}

/** 逐句气泡轮播:reduced-motion 一次性静态展示;轮播结束回调一次。 */
function BubbleCarousel({ lines, onFinished }: { lines: ChapterBubble[]; onFinished?: () => void }) {
  const reduced = usePrefersReducedMotion()
  const [visibleCount, setVisibleCount] = useState(() => (reduced ? lines.length : 1))
  useEffect(() => {
    if (visibleCount >= lines.length) { onFinished?.(); return }
    const timer = window.setTimeout(() => setVisibleCount((count) => Math.min(lines.length, count + 1)), LINE_MS)
    return () => window.clearTimeout(timer)
    // onFinished 稳定引用由调用方保证(useCallback);仅在句数推进时重排
  }, [visibleCount, lines.length]) // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="p13-bubbles">
    {lines.slice(0, visibleCount).map((line, index) => <div key={index} className={`p13-bubble${index % 2 === 1 ? ' is-right' : ''}`}>
      <img className="p13-bubble-avatar" src={line.asset} alt="" aria-hidden="true" />
      <span className="p13-bubble-text"><b>{line.name}</b><ChapterLineText line={line} /></span>
    </div>)}
  </div>
}

/** 完成练习后的角色互动弹窗:逐句轮播,可跳过;结束后给「收下这一章」。 */
export function ChapterInteractionDialog({ chapter, lines, onClose }: { chapter: number; lines: ChapterBubble[]; onClose: () => void }) {
  const s = usePracticeToolsText()
  const reduced = usePrefersReducedMotion()
  const [skipped, setSkipped] = useState(false)
  const [finished, setFinished] = useState(false)
  const done = reduced || skipped || finished
  return <AppDialog label={s('故事章节 · 第 {{chapter}} 章', { chapter })} overlayClassName="p13-chapter-overlay" onClose={onClose}>
    <div className="p13-pop" onClick={(event) => event.stopPropagation()}>
      <span className="p13-pop__spark" aria-hidden="true">✦</span>
      <b className="p13-pop__title">{s('故事章节 · 第 {{chapter}} 章', { chapter })}</b>
      {skipped
        ? <div className="p13-bubbles">{lines.map((line, index) => <div key={index} className={`p13-bubble${index % 2 === 1 ? ' is-right' : ''}`}>
            <img className="p13-bubble-avatar" src={line.asset} alt="" aria-hidden="true" />
            <span className="p13-bubble-text"><b>{line.name}</b><ChapterLineText line={line} /></span>
          </div>)}</div>
        : <BubbleCarousel lines={lines} onFinished={() => setFinished(true)} />}
      <div className="p13-chapter-actions">
        {!done && <button type="button" className="sd-btn sd-btn-quiet" onClick={() => setSkipped(true)}>{s('跳过')}</button>}
        {done && <button type="button" className="sd-btn sd-btn-primary" onClick={onClose}><Sparkles size={15} />{s('收下这一章')}</button>}
      </div>
    </div>
  </AppDialog>
}

/** 「故事章节」入口弹窗:已解锁章节列表 + 重播;下一章进度诚实提示。 */
export function StoryChaptersDialog({ chapters, remaining, onClose }: { chapters: ChapterScript[]; remaining: number; onClose: () => void }) {
  const s = usePracticeToolsText()
  const [replay, setReplay] = useState<ChapterScript | null>(null)
  if (replay) {
    return <AppDialog label={s('重播 · 第 {{chapter}} 章', { chapter: replay.chapter })} overlayClassName="p13-chapter-overlay" onClose={() => setReplay(null)}>
      <div className="p13-pop" onClick={(event) => event.stopPropagation()}>
        <b className="p13-pop__title">{s('故事章节 · 第 {{chapter}} 章', { chapter: replay.chapter })}</b>
        <div className="p13-bubbles">{replay.lines.map((line, index) => <div key={index} className={`p13-bubble${index % 2 === 1 ? ' is-right' : ''}`}>
          <img className="p13-bubble-avatar" src={line.asset} alt="" aria-hidden="true" />
          <span className="p13-bubble-text"><b>{line.name}</b><ChapterLineText line={line} /></span>
        </div>)}</div>
        <div className="p13-chapter-actions">
          <button type="button" className="sd-btn sd-btn-quiet" onClick={() => setReplay(null)}><ChevronLeft size={15} />{s('回到章节列表')}</button>
        </div>
      </div>
    </AppDialog>
  }
  return <AppDialog label={s('故事章节')} overlayClassName="p13-chapter-overlay" onClose={onClose}>
    <div className="p13-pop" onClick={(event) => event.stopPropagation()}>
      <b className="p13-pop__title"><BookOpen size={16} /> {s('故事章节')}</b>
      {chapters.length === 0
        ? <p className="p13-pop__line">{s('再打卡 {{remaining}} 次，就能解锁第 1 章啦。每天练一点，故事就会一页一页亮起来。', { remaining })}</p>
        : <div className="p13-chapter-list">
            {chapters.map((chapter) => <button key={chapter.chapter} type="button" className="p13-chapter-row" onClick={() => setReplay(chapter)}>
              <b>{s('第 {{chapter}} 章', { chapter: chapter.chapter })}</b>
              <small>{chapter.lines[0] && <ChapterLineText line={chapter.lines[0]} />}</small>
              <span className="p13-chapter-replay">{s('重播')}</span>
            </button>)}
            <p className="p13-chapter-next"><small>{s('再打卡 {{remaining}} 次，解锁第 {{chapter}} 章。', { remaining, chapter: chapters.length + 1 })}</small></p>
          </div>}
      <div className="p13-chapter-actions">
        <button type="button" className="sd-btn sd-btn-primary" onClick={onClose}>{s('知道啦')}</button>
      </div>
    </div>
  </AppDialog>
}
