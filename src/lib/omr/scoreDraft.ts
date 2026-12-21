export const SCORE_DRAFT_MAX_BYTES = 12 * 1024 * 1024
export const DEFAULT_SCORE_TEMPO_BPM = 120
export const DEFAULT_SCORE_BEATS_PER_BAR = 4

const SUPPORTED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const IMAGE_DATA_URL = /^data:(?:image\/jpeg|image\/png|image\/webp);base64,[A-Za-z0-9+/=]+$/

export type ScoreDraftRequest = {
  fileName: string
  mimeType: string
  dataUrl: string
  pageNumber: number
  byteLength?: number
}

export type ScoreDraftEvent = {
  id: string
  bar: number
  beat: number
  /** Beats occupied by this event. Legacy drafts are migrated with one beat. */
  durationBeats?: number
  kind: 'note' | 'chord' | 'strum'
  chord?: string
  strings?: number[]
  frets?: number[]
  strumDirection?: 'up' | 'down'
  fingers?: number[]
  confidence: number
  /** Recognition output must be reviewed before it becomes a practice score. */
  reviewState?: ScoreDraftReviewState
}

export type ScoreDraft = {
  /** V1 drafts omit this and remain readable through migrateScoreDraft. */
  schemaVersion?: 2
  title: string
  tuning: 'standard'
  /** Optional score timing metadata; missing values use the conservative default. */
  tempoBpm?: number
  beatsPerBar?: number
  /** Guitar TAB is the default; numbered notation is an optional learner view. */
  notation?: ScoreDraftNotation
  events: ScoreDraftEvent[]
  /** Kept only for interchange; the learner-facing view is never staff-first. */
  rawMusicXml?: string
  provenance?: ScoreDraftProvenance
  warnings?: string[]
}

export type ScoreDraftNotation = 'tab' | 'numbered'
export type ScoreDraftReviewState = 'confirmed' | 'needs-review' | 'unknown'

export type ScoreDraftProvenance = {
  providerId: string
  modelVersion?: string
  inputHash: string
}

export type ScoreDraftV2 = Omit<ScoreDraft, 'schemaVersion' | 'notation' | 'provenance' | 'warnings' | 'events'> & {
  schemaVersion: 2
  notation: ScoreDraftNotation
  events: ScoreDraftEventV2[]
  provenance: ScoreDraftProvenance
  warnings: string[]
}

export type ScoreDraftEventV2 = Omit<ScoreDraftEvent, 'durationBeats' | 'reviewState'> & {
  durationBeats: number
  reviewState: ScoreDraftReviewState
}

export type ScoreDraftValidationResult =
  | { ok: true; value: ScoreDraftV2 }
  | { ok: false; errors: string[] }

export type ScoreDraftValidation =
  | { ok: true; value: ScoreDraftRequest }
  | { ok: false; errors: string[] }

export type ScoreDraftResult =
  | { status: 'ready'; draft: ScoreDraftV2 }
  | { status: 'invalid-request'; errors: string[] }
  | {
      status: 'unavailable'
      reason: 'missing-api-key' | 'provider-unavailable' | 'invalid-provider-response'
      retryable: boolean
    }

export type OpenAIScoreDraftOptions = {
  /** Supply this only in the server process; never expose it to the PWA. */
  apiKey?: string
  endpoint?: string
  model?: string
  fetch?: typeof fetch
}

export type OpenAIScoreDraftClient = {
  generate(request: unknown): Promise<ScoreDraftResult>
}

export type OmrProvider = {
  id: string
  generate(input: ScoreDraftRequest): Promise<ScoreDraftResult>
}

const LEGACY_MIGRATION_WARNING = '已从旧版谱面草稿迁移，请在练习前完成校对。'
const LEGACY_PROVENANCE: ScoreDraftProvenance = { providerId: 'legacy-score-draft', inputHash: 'legacy:unknown' }

/**
 * Canonicalize persisted V1/V2 data at the storage/provider boundary. This
 * makes TAB the safe default while allowing a user-selected numbered view.
 */
export function migrateScoreDraft(input: ScoreDraft): ScoreDraftV2 {
  if (input.schemaVersion === 2) {
    if (!isRecord(input) || typeof input.title !== 'string' || !input.title.trim() || input.tuning !== 'standard' || !isValidNotation(input.notation) || !Array.isArray(input.events) || !parseProvenance(input.provenance) || !isStringArray(input.warnings) || !validOptionalTempo(input.tempoBpm) || !validOptionalBeatsPerBar(input.beatsPerBar) || (input.rawMusicXml !== undefined && input.rawMusicXml !== null && typeof input.rawMusicXml !== 'string')) {
      throw new Error('谱面草稿格式无效')
    }

    const eventIds = new Set<string>()
    const events = input.events.map((rawEvent) => {
      const event = parseScoreDraftEvent(rawEvent)
      if (!event || !hasV2EventFields(event) || !isRecord(rawEvent) || !positionsMatchRaw(rawEvent) || eventIds.has(event.id)) throw new Error('谱面草稿格式无效')
      eventIds.add(event.id)
      return {
        ...event,
        durationBeats: event.durationBeats,
        reviewState: event.reviewState,
      }
    })

    return {
      schemaVersion: 2,
      title: input.title,
      tuning: 'standard',
      ...(validTempo(input.tempoBpm) ? { tempoBpm: input.tempoBpm } : {}),
      ...(validBeatsPerBar(input.beatsPerBar) ? { beatsPerBar: input.beatsPerBar } : {}),
      notation: input.notation,
      ...(typeof input.rawMusicXml === 'string' ? { rawMusicXml: input.rawMusicXml } : {}),
      events,
      provenance: parseProvenance(input.provenance)!,
      warnings: [...input.warnings],
    }
  }

  return {
    schemaVersion: 2,
    title: input.title,
    tuning: input.tuning,
    ...(validTempo(input.tempoBpm) ? { tempoBpm: input.tempoBpm } : {}),
    ...(validBeatsPerBar(input.beatsPerBar) ? { beatsPerBar: input.beatsPerBar } : {}),
    notation: input.notation ?? 'tab',
    ...(typeof input.rawMusicXml === 'string' ? { rawMusicXml: input.rawMusicXml } : {}),
    events: input.events.map((event) => ({
      ...event,
      durationBeats: positiveNumber(event.durationBeats) ? event.durationBeats : 1,
      reviewState: event.reviewState ?? 'needs-review',
    })),
    provenance: input.provenance ?? LEGACY_PROVENANCE,
    warnings: input.warnings ?? [LEGACY_MIGRATION_WARNING],
  }
}

/** Validate untrusted provider/persisted data before it can reach the UI. */
export function validateScoreDraft(input: unknown): ScoreDraftValidationResult {
  if (!isRecord(input)) return { ok: false, errors: ['谱面草稿格式无效'] }
  if (typeof input.title !== 'string' || !input.title.trim()) return { ok: false, errors: ['谱面标题无效'] }
  if (input.tuning !== 'standard') return { ok: false, errors: ['调弦格式无效'] }
  if (!validOptionalTempo(input.tempoBpm)) return { ok: false, errors: ['速度格式无效'] }
  if (!validOptionalBeatsPerBar(input.beatsPerBar)) return { ok: false, errors: ['拍号格式无效'] }
  if (input.schemaVersion !== undefined && input.schemaVersion !== 2) return { ok: false, errors: ['谱面版本无效'] }
  if (input.notation !== undefined && input.notation !== 'tab' && input.notation !== 'numbered') return { ok: false, errors: ['谱面视图无效'] }
  if (input.rawMusicXml !== undefined && input.rawMusicXml !== null && typeof input.rawMusicXml !== 'string') return { ok: false, errors: ['MusicXML 格式无效'] }
  if (!Array.isArray(input.events)) return { ok: false, errors: ['谱面事件无效'] }

  const isV2 = input.schemaVersion === 2
  const rawEvents = input.events
  const events = rawEvents.map(parseScoreDraftEvent)
  const errors: string[] = []
  const eventIds = new Set<string>()
  for (const [index, rawEvent] of rawEvents.entries()) {
    const event = events[index]
    const id = eventId(rawEvent, index)
    if (isV2 && isRecord(rawEvent)) {
      if (!positiveNumber(rawEvent.durationBeats)) errors.push(`事件 ${id} 的时值无效`)
      if (!isReviewState(rawEvent.reviewState)) errors.push(`事件 ${id} 的校对状态无效`)
      if (!positionsMatchRaw(rawEvent)) errors.push(`事件 ${id} 的弦品位置无效`)
    }
    if (!event) errors.push(`事件 ${id} 格式无效`)
    else if (eventIds.has(event.id)) errors.push(`事件 ${event.id} 的 ID 重复`)
    else eventIds.add(event.id)
  }
  if (errors.length) return { ok: false, errors }

  if (isV2) {
    if (!parseProvenance(input.provenance)) errors.push('识谱来源无效')
    if (!isStringArray(input.warnings)) errors.push('谱面警告无效')
  }
  if (errors.length) return { ok: false, errors }

  const draft = migrateScoreDraft({
    title: input.title,
    tuning: 'standard',
    ...(validTempo(input.tempoBpm) ? { tempoBpm: input.tempoBpm } : {}),
    ...(validBeatsPerBar(input.beatsPerBar) ? { beatsPerBar: input.beatsPerBar } : {}),
    ...(input.schemaVersion === 2 ? { schemaVersion: 2 } : {}),
    ...(input.notation === 'tab' || input.notation === 'numbered' ? { notation: input.notation } : {}),
    ...(typeof input.rawMusicXml === 'string' ? { rawMusicXml: input.rawMusicXml } : {}),
    events: events.filter((event): event is ScoreDraftEvent => event !== undefined),
    ...(parseProvenance(input.provenance) ? { provenance: parseProvenance(input.provenance)! } : {}),
    ...(isStringArray(input.warnings) ? { warnings: input.warnings } : {}),
  })

  return errors.length ? { ok: false, errors } : { ok: true, value: draft }
}

/** Parse a route response defensively so malformed provider JSON never reaches React. */
export function parseScoreDraftResult(input: unknown): ScoreDraftResult | undefined {
  if (!isRecord(input) || typeof input.status !== 'string') return undefined
  if (input.status === 'ready') {
    const validation = validateScoreDraft(input.draft)
    return validation.ok ? { status: 'ready', draft: validation.value } : undefined
  }
  if (input.status === 'invalid-request' && isStringArray(input.errors)) return { status: 'invalid-request', errors: input.errors }
  if (input.status === 'unavailable' && isUnavailableReason(input.reason) && typeof input.retryable === 'boolean') {
    return { status: 'unavailable', reason: input.reason, retryable: input.retryable }
  }
  return undefined
}

export function validateScoreDraftRequest(input: unknown): ScoreDraftValidation {
  if (!isRecord(input)) return { ok: false, errors: ['请求格式无效'] }

  const errors: string[] = []
  const fileName = typeof input.fileName === 'string' ? input.fileName.trim() : ''
  const mimeType = typeof input.mimeType === 'string' ? input.mimeType : ''
  const dataUrl = typeof input.dataUrl === 'string' ? input.dataUrl : ''
  const pageNumber = typeof input.pageNumber === 'number' ? input.pageNumber : undefined

  if (!fileName || fileName.length > 180) errors.push('文件名无效')
  if (mimeType === 'application/pdf') return { ok: false, errors: ['请先将 PDF 渲染为图片页'] }
  if (!SUPPORTED_MIME_TYPES.has(mimeType)) errors.push('仅支持 JPG、PNG 或 WEBP')
  if (!IMAGE_DATA_URL.test(dataUrl)) errors.push('图片数据格式无效')
  if (!Number.isInteger(pageNumber) || !pageNumber || pageNumber < 1 || pageNumber > 100) errors.push('页码无效')

  // ponytail: the encoded payload is the trust boundary; browser metadata is advisory.
  const measuredBytes = decodedDataUrlBytes(dataUrl)
  if (!Number.isFinite(measuredBytes) || measuredBytes < 1 || measuredBytes > SCORE_DRAFT_MAX_BYTES) {
    errors.push('文件不能超过 12MB')
  }

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: {
      fileName,
      mimeType,
      dataUrl,
      pageNumber: pageNumber as number,
      ...(typeof input.byteLength === 'number' ? { byteLength: input.byteLength } : {}),
    },
  }
}

/**
 * Server-side boundary for OpenAI vision. It deliberately accepts injected
 * credentials and fetch so no client bundle can accidentally contain a key.
 */
export function createOpenAIScoreDraftClient(options: OpenAIScoreDraftOptions): OpenAIScoreDraftClient {
  const endpoint = options.endpoint ?? 'https://api.openai.com/v1/chat/completions'
  const model = options.model ?? 'gpt-4.1-mini'

  return {
    async generate(input: unknown): Promise<ScoreDraftResult> {
      const validation = validateScoreDraftRequest(input)
      if (!validation.ok) return { status: 'invalid-request', errors: validation.errors }
      if (!options.apiKey) return { status: 'unavailable', reason: 'missing-api-key', retryable: false }

      const fetcher = options.fetch ?? globalThis.fetch
      if (!fetcher) return { status: 'unavailable', reason: 'provider-unavailable', retryable: true }

      try {
        const response = await fetcher(endpoint, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model,
            temperature: 0,
            response_format: { type: 'json_schema', json_schema: SCORE_DRAFT_SCHEMA },
            messages: [
              {
                role: 'system',
                content: 'Read this guitar score page into editable guitar events. Prefer TAB positions; numbered notation is allowed only when source notation is numbered. Include tempoBpm and beatsPerBar when clearly visible; use null when either is unclear. Return only the requested JSON. Mark unclear events as unknown or needs-review; never invent unclear notes.',
              },
              {
                role: 'user',
                content: [
                  { type: 'text', text: `Score page ${validation.value.pageNumber}; source filename: ${validation.value.fileName}` },
                  { type: 'image_url', image_url: { url: validation.value.dataUrl, detail: 'high' } },
                ],
              },
            ],
          }),
        })

        if (!response.ok) {
          return {
            status: 'unavailable',
            reason: 'provider-unavailable',
            retryable: response.status >= 500 || response.status === 429,
          }
        }

        const body = await response.json().catch(() => undefined)
        const content = responseContent(body)
        const draft = content ? parseScoreDraft(content) : undefined
        if (!draft) return { status: 'unavailable', reason: 'invalid-provider-response', retryable: false }
        return { status: 'ready', draft }
      } catch {
        return { status: 'unavailable', reason: 'provider-unavailable', retryable: true }
      }
    },
  }
}

export const SCORE_DRAFT_SCHEMA = {
  name: 'guitar_score_draft',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['schemaVersion', 'title', 'tuning', 'tempoBpm', 'beatsPerBar', 'notation', 'rawMusicXml', 'events', 'provenance', 'warnings'],
    properties: {
      schemaVersion: { type: 'integer', enum: [2] },
      title: { type: 'string' },
      tuning: { type: 'string', enum: ['standard'] },
      tempoBpm: { type: ['number', 'null'], minimum: 20, maximum: 300 },
      beatsPerBar: { type: ['integer', 'null'], minimum: 1, maximum: 16 },
      notation: { type: 'string', enum: ['tab', 'numbered'] },
      rawMusicXml: { type: ['string', 'null'] },
      events: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'bar', 'beat', 'durationBeats', 'kind', 'chord', 'strings', 'frets', 'strumDirection', 'fingers', 'confidence', 'reviewState'],
          properties: {
            id: { type: 'string' },
            bar: { type: 'integer', minimum: 1 },
            beat: { type: 'number', exclusiveMinimum: 0 },
            durationBeats: { type: 'number', exclusiveMinimum: 0 },
            kind: { type: 'string', enum: ['note', 'chord', 'strum'] },
            chord: { type: ['string', 'null'] },
            strings: { type: ['array', 'null'], items: { type: 'integer', minimum: 1, maximum: 6 } },
            frets: { type: ['array', 'null'], items: { type: 'integer', minimum: 0, maximum: 24 } },
            strumDirection: { type: ['string', 'null'], enum: ['up', 'down', null] },
            fingers: { type: ['array', 'null'], items: { type: 'integer', minimum: 0, maximum: 4 } },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            reviewState: { type: 'string', enum: ['confirmed', 'needs-review', 'unknown'] },
          },
        },
      },
      provenance: {
        type: 'object',
        additionalProperties: false,
        required: ['providerId', 'modelVersion', 'inputHash'],
        properties: {
          providerId: { type: 'string' },
          modelVersion: { type: ['string', 'null'] },
          inputHash: { type: 'string' },
        },
      },
      warnings: { type: 'array', items: { type: 'string' } },
    },
  },
} as const

function responseContent(value: unknown): string | undefined {
  if (!isRecord(value) || !Array.isArray(value.choices)) return undefined
  const message = value.choices[0]
  if (!isRecord(message) || !isRecord(message.message)) return undefined
  return typeof message.message.content === 'string' ? message.message.content : undefined
}

function parseScoreDraft(content: string): ScoreDraftV2 | undefined {
  try {
    const value = JSON.parse(content) as unknown
    const validation = validateScoreDraft(isRecord(value) && value.schemaVersion === undefined ? withLegacyProviderDefaults(value) : value)
    return validation.ok ? validation.value : undefined
  } catch {
    return undefined
  }
}

function withLegacyProviderDefaults(value: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: 2,
    notation: 'tab',
    rawMusicXml: null,
    ...value,
    events: Array.isArray(value.events) ? value.events.map((event) => isRecord(event) ? {
      durationBeats: 1,
      reviewState: 'needs-review',
      ...event,
    } : event) : value.events,
    provenance: { providerId: 'openai-vision', modelVersion: null, inputHash: 'provider:unknown' },
    warnings: ['识谱结果需要校对。'],
  }
}

function parseScoreDraftEvent(value: unknown): ScoreDraftEvent | undefined {
  if (!isRecord(value)) return undefined
  const { id, bar, beat, kind, confidence } = value
  if (!nonEmptyString(id) || !isPositiveInteger(bar) || !finitePositive(beat) || !isEventKind(kind) || !finiteBetween(confidence, 0, 1)) {
    return undefined
  }

  if (!optionalString(value.chord) || !optionalNumberArray(value.strings, 1, 6) || !optionalNumberArray(value.frets, 0, 24) || !optionalNumberArray(value.fingers, 0, 4) || !optionalStrumDirection(value.strumDirection) || !optionalNumber(value.durationBeats) || !optionalReviewState(value.reviewState)) return undefined
  return {
    id,
    bar,
    beat,
    kind,
    confidence,
    ...(typeof value.chord === 'string' ? { chord: value.chord } : {}),
    ...(Array.isArray(value.strings) ? { strings: value.strings as number[] } : {}),
    ...(Array.isArray(value.frets) ? { frets: value.frets as number[] } : {}),
    ...(value.strumDirection === 'up' || value.strumDirection === 'down' ? { strumDirection: value.strumDirection } : {}),
    ...(Array.isArray(value.fingers) ? { fingers: value.fingers as number[] } : {}),
    ...(typeof value.durationBeats === 'number' ? { durationBeats: value.durationBeats } : {}),
    ...(typeof value.reviewState === 'string' ? { reviewState: value.reviewState as ScoreDraftReviewState } : {}),
  }
}

function decodedDataUrlBytes(dataUrl: string): number {
  const payload = dataUrl.split(',', 2)[1]
  if (!payload) return Number.NaN
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
  return Math.floor((payload.length * 3) / 4) - padding
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function validTempo(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 20 && value <= 300
}

function validOptionalTempo(value: unknown): value is number | null | undefined {
  return value === undefined || value === null || validTempo(value)
}

function validBeatsPerBar(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 16
}

function validOptionalBeatsPerBar(value: unknown): value is number | null | undefined {
  return value === undefined || value === null || validBeatsPerBar(value)
}

function isEventKind(value: unknown): value is ScoreDraftEvent['kind'] {
  return value === 'note' || value === 'chord' || value === 'strum'
}

function isValidNotation(value: unknown): value is ScoreDraftNotation {
  return value === 'tab' || value === 'numbered'
}

function hasV2EventFields(event: ScoreDraftEvent): event is ScoreDraftEventV2 {
  return positiveNumber(event.durationBeats) && isReviewState(event.reviewState)
}

function positionsMatchRaw(event: Record<string, unknown>) {
  return ((event.strings === undefined || event.strings === null) && (event.frets === undefined || event.frets === null))
    || (Array.isArray(event.strings) && Array.isArray(event.frets) && event.strings.length === event.frets.length)
}

function parseProvenance(value: unknown): ScoreDraftProvenance | undefined {
  if (!isRecord(value) || !nonEmptyString(value.providerId) || typeof value.inputHash !== 'string' || (value.modelVersion !== undefined && value.modelVersion !== null && typeof value.modelVersion !== 'string')) return undefined
  return {
    providerId: value.providerId,
    ...(typeof value.modelVersion === 'string' ? { modelVersion: value.modelVersion } : {}),
    inputHash: value.inputHash,
  }
}

function isReviewState(value: unknown): value is ScoreDraftReviewState {
  return value === 'confirmed' || value === 'needs-review' || value === 'unknown'
}

function isUnavailableReason(value: unknown): value is Extract<ScoreDraftResult, { status: 'unavailable' }>['reason'] {
  return value === 'missing-api-key' || value === 'provider-unavailable' || value === 'invalid-provider-response'
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function eventId(value: unknown, index: number) {
  return isRecord(value) && typeof value.id === 'string' && value.id ? value.id : String(index + 1)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function finitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1
}

function finiteBetween(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

function positiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function optionalString(value: unknown): boolean {
  return value === undefined || value === null || typeof value === 'string'
}

function optionalNumber(value: unknown): boolean {
  return value === undefined || value === null || positiveNumber(value)
}

function optionalNumberArray(value: unknown, min: number, max: number): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.every((item) => Number.isInteger(item) && item >= min && item <= max))
}

function optionalStrumDirection(value: unknown): boolean {
  return value === undefined || value === null || value === 'up' || value === 'down'
}

function optionalReviewState(value: unknown): boolean {
  return value === undefined || value === null || isReviewState(value)
}
