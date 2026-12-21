import type { DailyKnowledgeSourceReference } from '../../lib/api/dailyKnowledgeCards'
import './daily-knowledge-card.css'

type Locale = 'zh-CN' | 'en'

function safeReference(ref: DailyKnowledgeSourceReference, locale: Locale): boolean {
  try {
    const url = new URL(ref.url)
    return typeof ref.url === 'string' && ref.url.length <= 1000 && !/[\\\s]/u.test(ref.url)
      && url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password
      && [ref.title?.[locale], ref.publisher?.[locale]].every((value) => typeof value === 'string' && Boolean(value.trim()) && value.length <= 200)
      && /^\d{4}-\d{2}-\d{2}$/.test(ref.verifiedAt)
      && Number.isFinite(Date.parse(`${ref.verifiedAt}T00:00:00Z`))
      && new Date(`${ref.verifiedAt}T00:00:00Z`).toISOString().slice(0, 10) === ref.verifiedAt && /^[a-f0-9]{64}$/.test(ref.captureSha256)
      && typeof ref.evidenceId === 'string' && /^[a-z0-9][a-z0-9/-]{2,159}$/.test(ref.evidenceId)
  } catch { return false }
}

/** Links are frozen topic evidence, never inferred from a category-only source note. */
export function KnowledgeSources({ references, categoryNote, locale, showEvidence = false }: {
  references?: DailyKnowledgeSourceReference[]
  categoryNote?: string
  locale: Locale
  showEvidence?: boolean
}) {
  const valid = Array.isArray(references) ? references.slice(0, 8).filter((ref) => ref && safeReference(ref, locale)) : []
  if (!valid.length) return categoryNote || references?.length ? <p className="daily-knowledge-card-source">
    {locale === 'en' ? 'Source category (no verified reference): ' : '来源类别（未附核验文献）：'}
    {categoryNote || (locale === 'en' ? 'Reference data is unavailable.' : '文献数据暂不可用。')}
  </p> : null
  return <section className="daily-knowledge-sources" aria-label={locale === 'en' ? 'Knowledge sources' : '知识来源'}>
    <p className="daily-knowledge-card-source"><strong>{locale === 'en' ? 'Verified sources' : '已核对来源'}</strong></p>
    <ul>{valid.map((ref, index) => <li key={`${ref.id}-${index}`}>
      <a href={ref.url} target="_blank" rel="noopener noreferrer">{ref.title[locale]}</a>
      <span> · {ref.publisher[locale]} · {locale === 'en' ? 'Checked ' : '核对于 '}<time dateTime={ref.verifiedAt}>{ref.verifiedAt}</time></span>
      {showEvidence && <details><summary>{locale === 'en' ? 'Evidence record' : '证据记录'}</summary>
        <p>{ref.evidenceId}<br /><code>SHA-256: {ref.captureSha256}</code></p>
      </details>}
    </li>)}</ul>
  </section>
}
