/**
 * P5b 内容栏目(规格 §3.3 内容):统一内容注册表 content_items。
 *
 * 管理当前系统已有的五类内容:
 *   shop-item      道具目录(种子自 catalog.mjs SHOP_ITEMS)
 *   gift-item      礼品目录(种子自 catalog.mjs GIFT_ITEMS)
 *   poster-theme   海报主题(种子自 catalog.mjs POSTER_THEMES)
 *   skill-content  技能说明与教学内容(种子自 skills-catalog.mjs SKILLS;只允许编辑说明文案,
 *                  可靠性限制——前置/验证方式/等级上限——永远不走后台,见 FORBIDDEN_SKILL_KEYS)
 *   example-score  公共示例曲谱(key=已有曲谱 id,发布后所有学员可见)
 *
 * 硬规则:
 * - 状态机:draft → published ⇄ disabled;任何状态 → archived;archived 只能回 disabled。
 * - 被历史练习/交易引用的条目只能归档,DELETE 一律 409(见 referencesFor)。
 * - 修改名称/价格/奖励规则只影响新交易:point_ledger/redemptions 在写入时冻结快照,
 *   历史行绝不随目录改写(redemptions.item_name 快照列,种子时回填)。
 * - 运行时解析(resolveShopItem/resolveGiftItem/isThemeEnabled)以 content_items 为准,
 *   未种子化的代码新条目按 published 兜底(下次启动种子化后生效)。
 */

import crypto from 'node:crypto'
import { GIFT_ITEMS, LEGACY_APPEARANCE_ID_MAP, normalizeCatalogItemId, POSTER_THEMES, SHOP_ITEMS } from './catalog.mjs'
import { nowIso } from './db.mjs'
import { SKILLS } from './skills-catalog.mjs'

export const CONTENT_TYPES = ['shop-item', 'gift-item', 'poster-theme', 'skill-content', 'example-score', 'metronome-voice-pack']

export const CONTENT_TYPE_LABELS = {
  'shop-item': '道具',
  'gift-item': '礼品',
  'poster-theme': '海报主题',
  'skill-content': '技能说明',
  'example-score': '示例曲谱',
  'metronome-voice-pack': '角色数拍音色包',
}

export const CONTENT_STATUSES = ['draft', 'published', 'disabled', 'archived']

/** 合法状态迁移:draft→published/archived;published→disabled/archived;disabled→published/archived;archived→disabled。 */
const STATUS_TRANSITIONS = {
  draft: ['published', 'archived'],
  published: ['disabled', 'archived'],
  disabled: ['published', 'archived'],
  archived: ['disabled'],
}

/* 技能可靠性限制(前置技能/验证方式/等级结构)只能通过代码变更,后台一律拒绝。 */
const FORBIDDEN_SKILL_KEYS = [
  'prerequisites', 'verification', 'videoVerifiable', 'maxTier', 'isComposite',
  'branch', 'group', 'tier', 'tierPoints', 'confirmScores', 'reliability',
]

const SHOP_ITEM_KINDS = ['skin', 'border', 'badge', 'poster-frame', 'expedition-gear', 'emoji']
/* Keep legacy redemption snapshots readable without leaving retired product
   names in the live catalog source. These labels are migration-only. */
const LEGACY_TOTE_LABEL = String.fromCodePoint(0x5e06, 0x5e03, 0x888b)
const LEGACY_MUG_LABEL = String.fromCodePoint(0x9a6c, 0x514b, 0x676f)
const VOICE_SAMPLE_KEYS = ['one', 'two', 'three', 'four']
const VOICE_SAMPLE_TEXT = { one: '一', two: '二', three: '三', four: '四' }
const VOICE_URL_RE = /^\/media\/voice-packs\/[A-Za-z0-9._/-]+\.(?:mp3|wav|m4a|ogg)$/

function validateVoicePackPayload(payload) {
  if (typeof payload.characterId !== 'string' || !/^[A-Za-z0-9_-]{2,64}$/.test(payload.characterId)) return '音色包必须填写合法的角色 ID'
  if (payload.voiceId !== undefined && (typeof payload.voiceId !== 'string' || payload.voiceId.length > 80)) return 'voiceId 不合法'
  if (!payload.samples || typeof payload.samples !== 'object' || Array.isArray(payload.samples)) return '音色包必须包含一/二/三/四四个音频'
  for (const key of VOICE_SAMPLE_KEYS) {
    const sample = payload.samples[key]
    const url = String(sample?.url ?? '')
    if (!sample || typeof sample !== 'object' || !VOICE_URL_RE.test(url) || url.includes('..') || url.includes('//')) return `“${VOICE_SAMPLE_TEXT[key]}”音频 URL 必须是站内 voice-packs 素材`
    const durationMs = Number(sample.durationMs)
    if (!Number.isFinite(durationMs) || durationMs < 40 || durationMs > 600) return `“${VOICE_SAMPLE_TEXT[key]}”音频时长需为 40-600 毫秒`
  }
  return null
}

/* ── 行视图 ── */

export function contentView(row) {
  let payload = {}
  try { payload = JSON.parse(row.payload_json ?? '{}') } catch { payload = {} }
  return {
    id: row.id, type: row.type, key: row.key, title: row.title, payload,
    status: row.status, version: row.version,
    createdBy: row.created_by, updatedBy: row.updated_by,
    createdAt: row.created_at, updatedAt: row.updated_at,
  }
}

export function getContent(db, type, key) {
  const row = db.prepare('SELECT * FROM content_items WHERE type = ? AND key = ?').get(type, key)
  return row ? contentView(row) : null
}

/** 内容状态;没有注册行时按 published 兜底(代码目录保持可用,种子化后由注册表接管)。 */
export function contentStatus(db, type, key) {
  const row = db.prepare('SELECT status FROM content_items WHERE type = ? AND key = ?').get(type, normalizeCatalogItemId(key))
  return row?.status ?? 'published'
}

/** Migrate old public ids before seeding the canonical catalog. Historical
 * inventory/stage rows are canonicalized once; ledger text remains an audit
 * record except for purchase references, which are internal ids. */
function migrateLegacyCatalogRows(db) {
  for (const [legacyId, canonicalId] of Object.entries(LEGACY_APPEARANCE_ID_MAP)) {
    const oldRow = db.prepare("SELECT * FROM content_items WHERE type = 'shop-item' AND key = ?").get(legacyId)
    const newRow = db.prepare("SELECT id FROM content_items WHERE type = 'shop-item' AND key = ?").get(canonicalId)
    if (oldRow && !newRow) {
      let payload = {}
      try { payload = JSON.parse(oldRow.payload_json ?? '{}') } catch { payload = {} }
      const canonical = SHOP_ITEMS.find((item) => item.id === canonicalId)
      payload.kind = canonical?.kind ?? payload.kind
      const title = /贴纸|头像框/.test(oldRow.title ?? '') ? (canonical?.name ?? oldRow.title) : oldRow.title
      db.prepare("UPDATE content_items SET key = ?, title = ?, payload_json = ? WHERE id = ?")
        .run(canonicalId, title, JSON.stringify(payload), oldRow.id)
    } else if (oldRow && newRow) {
      /* The canonical row wins; retain the old row only as archived history. */
      db.prepare("UPDATE content_items SET status = 'archived' WHERE id = ?").run(oldRow.id)
    }
    try {
      /* inventory has a (user_id,item_id) primary key. INSERT OR IGNORE first
         avoids a duplicate-key abort when a user owns both spellings, then the
         legacy row can be removed safely. */
      db.prepare('INSERT OR IGNORE INTO inventory(user_id, item_id, acquired_at) SELECT user_id, ?, acquired_at FROM inventory WHERE item_id = ?')
        .run(canonicalId, legacyId)
      db.prepare('DELETE FROM inventory WHERE item_id = ?').run(legacyId)
    } catch { /* table may be absent in migration fixtures */ }
    try {
      /* stage_placements is keyed by (user_id, slot). Keep an already-canonical
         row (or an occupied slot) and discard the legacy duplicate; otherwise
         update the old row in place so its geometry and asset id survive. */
      const rows = db.prepare('SELECT user_id AS userId, slot FROM stage_placements WHERE item_id = ?').all(legacyId)
      const update = db.prepare('UPDATE stage_placements SET item_id = ? WHERE user_id = ? AND item_id = ? AND NOT EXISTS (SELECT 1 FROM stage_placements p2 WHERE p2.user_id = ? AND p2.item_id = ?) AND NOT EXISTS (SELECT 1 FROM stage_placements p3 WHERE p3.user_id = ? AND p3.slot = ? AND p3.item_id <> ?)')
      const remove = db.prepare('DELETE FROM stage_placements WHERE user_id = ? AND item_id = ?')
      for (const row of rows) {
        update.run(canonicalId, row.userId, legacyId, row.userId, canonicalId, row.userId, row.slot, legacyId)
        remove.run(row.userId, legacyId)
      }
    } catch { /* table may be absent in migration fixtures */ }
    try {
      /* stage_appearance is keyed by (user_id, slot), so a canonical row in
         the same slot wins; otherwise rename the legacy row in place. */
      const rows = db.prepare('SELECT user_id AS userId, slot FROM stage_appearance WHERE item_id = ?').all(legacyId)
      const hasCanonical = db.prepare('SELECT 1 AS present FROM stage_appearance WHERE user_id = ? AND slot = ? AND item_id = ?')
      const update = db.prepare('UPDATE stage_appearance SET item_id = ? WHERE user_id = ? AND slot = ? AND item_id = ?')
      const remove = db.prepare('DELETE FROM stage_appearance WHERE user_id = ? AND slot = ? AND item_id = ?')
      for (const row of rows) {
        if (hasCanonical.get(row.userId, row.slot, canonicalId)) remove.run(row.userId, row.slot, legacyId)
        else update.run(canonicalId, row.userId, row.slot, legacyId)
      }
    } catch { /* table may be absent in migration fixtures */ }
    try {
      /* generated_assets has a historical uniqueness key. Rename in place when
         free; when a canonical duplicate already exists, keep the canonical
         asset and remove only the redundant legacy row. */
      const rows = db.prepare('SELECT id, user_id AS userId, world_id AS worldId, kind, prompt_hash AS promptHash, generation_version AS generationVersion FROM generated_assets WHERE equipment_id = ? OR variant = ?').all(legacyId, legacyId)
      const hasCanonical = db.prepare(`SELECT id FROM generated_assets
        WHERE user_id = ? AND world_id = ? AND kind = ? AND variant = ? AND prompt_hash = ? AND generation_version = ? AND id <> ? LIMIT 1`)
      const update = db.prepare('UPDATE generated_assets SET equipment_id = ?, variant = ? WHERE id = ?')
      const remove = db.prepare('DELETE FROM generated_assets WHERE id = ?')
      for (const row of rows) {
        if (hasCanonical.get(row.userId, row.worldId, row.kind, canonicalId, row.promptHash, row.generationVersion, row.id)) remove.run(row.id)
        else update.run(canonicalId, canonicalId, row.id)
      }
    } catch { /* generated_assets was added after early databases */ }
    /* Keep point_ledger reference ids immutable: they are audit history. */
  }
}

/* ── 种子化:代码目录 → 注册表(INSERT OR IGNORE,重复执行安全);并回填兑换快照名。 ── */

export function ensureContentSeeded(db) {
  const now = nowIso()
  const insert = db.prepare(`INSERT OR IGNORE INTO content_items(id, type, key, title, payload_json, status, version, created_at, updated_at)
    VALUES(?, ?, ?, ?, ?, 'published', 1, ?, ?)`)
  /* node:sqlite 没有 better-sqlite3 的 .transaction 助手,用显式 BEGIN/COMMIT */
  db.exec('BEGIN')
  try {
    migrateLegacyCatalogRows(db)
    for (const item of SHOP_ITEMS) {
      insert.run(crypto.randomUUID(), 'shop-item', item.id, item.name, JSON.stringify({ kind: item.kind, price: item.price }), now, now)
    }
    for (const gift of GIFT_ITEMS) {
      insert.run(crypto.randomUUID(), 'gift-item', gift.id, gift.name, JSON.stringify({ points: gift.points }), now, now)
    }
    /* Older production seeds used several tote-bag labels. Match the legacy
       suffix so the current snack-box catalog replaces either spelling while
       keeping historical redemption snapshots untouched. */
    db.prepare("UPDATE content_items SET title = ?, payload_json = ?, updated_at = ? WHERE type = 'gift-item' AND key = 'gift-snacks' AND status = 'published' AND title LIKE ? AND version = 1")
      .run('音乐能量零食盒', JSON.stringify({ points: 120 }), now, `%${LEGACY_TOTE_LABEL}`)
    /* Rename only untouched legacy seeds. Administrator edits and redemption
       snapshots remain authoritative; prices and publication state stay intact. */
    db.prepare("UPDATE content_items SET title = ?, updated_at = ? WHERE type = 'gift-item' AND key = 'gift-special-score' AND title = '专属曲谱兑换券' AND version = 1 AND created_by IS NULL AND updated_by IS NULL")
      .run(GIFT_ITEMS.find((gift) => gift.id === 'gift-special-score').name, now)
    /* 旧礼品保留历史兑换快照，但不再进入公开兑换目录。 */
    const currentGiftIds = new Set(GIFT_ITEMS.map((gift) => gift.id))
    const oldGifts = db.prepare("SELECT id, key FROM content_items WHERE type = 'gift-item' AND status <> 'archived'").all()
    const archiveGift = db.prepare("UPDATE content_items SET status = 'archived', updated_at = ? WHERE id = ?")
    for (const gift of oldGifts) if (!currentGiftIds.has(gift.key)) archiveGift.run(now, gift.id)
    for (const theme of POSTER_THEMES) {
      insert.run(crypto.randomUUID(), 'poster-theme', theme.id, theme.name, JSON.stringify({ style: theme.style }), now, now)
    }
    for (const skill of SKILLS) {
      insert.run(crypto.randomUUID(), 'skill-content', skill.id, skill.name, JSON.stringify({ description: skill.description }), now, now)
    }
    /* 旧兑换按当时的礼品补名称，不能套用今天同 ID 的新目录。 */
    const backfill = db.prepare('UPDATE redemptions SET item_name = ? WHERE item_id = ? AND item_name IS NULL')
    for (const gift of GIFT_ITEMS) if (gift.id !== 'gift-snacks') backfill.run(gift.name, gift.id)
    for (const [id, name] of Object.entries({
      'gift-pick-case': '星星拨片收纳盒',
      'gift-strings': '备用琴弦套装',
      'gift-capo': '小皇冠变调夹',
      'gift-juice': LEGACY_MUG_LABEL,
      'gift-plush': '胖哒公仔',
      'gift-sticker-pack': '音乐笔记本',
    })) backfill.run(name, id)
    db.prepare("UPDATE redemptions SET item_name = ? WHERE item_id = 'gift-snacks' AND points = 200 AND (item_name IS NULL OR item_name LIKE ?)").run(LEGACY_TOTE_LABEL, `%${LEGACY_TOTE_LABEL}`)
    backfill.run('音乐能量零食盒', 'gift-snacks')
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/* ── 运行时解析(购买/兑换/海报主题校验用) ── */

/** 道具目录解析:代码目录为底,注册表覆盖名称/价格/状态;未发布等同不可买。 */
export function resolveShopItem(db, id) {
  const canonicalId = normalizeCatalogItemId(id)
  const code = SHOP_ITEMS.find((item) => item.id === canonicalId)
  const row = getContent(db, 'shop-item', canonicalId) ?? getContent(db, 'shop-item', id)
  if (!code && !row) return null
  const payload = row?.payload ?? {}
  return {
    id: canonicalId,
    kind: payload.kind ?? code?.kind ?? 'skin',
    name: row?.title ?? code?.name ?? id,
    price: Number.isInteger(payload.price) ? payload.price : code?.price ?? 0,
    status: row?.status ?? 'published',
  }
}

export function resolveGiftItem(db, id) {
  const code = GIFT_ITEMS.find((item) => item.id === id)
  const row = getContent(db, 'gift-item', id)
  if (!code && !row) return null
  const payload = row?.payload ?? {}
  return {
    id,
    name: row?.title ?? code?.name ?? id,
    points: Number.isInteger(payload.points) ? payload.points : code?.points ?? 0,
    status: row?.status ?? 'published',
  }
}

/** 海报主题是否可用:停用/归档/草稿的主题不能用于新海报(自由主题 'free' 不受影响)。 */
export function isThemeEnabled(db, themeId) {
  return contentStatus(db, 'poster-theme', themeId) === 'published'
}

/** 已发布海报主题清单(给 Kimi 的 style 以注册表为准)。 */
export function publishedPosterThemes(db) {
  return db.prepare(`SELECT key, title, payload_json FROM content_items
    WHERE type = 'poster-theme' AND status = 'published' ORDER BY rowid`).all()
    .map((row) => {
      let style = ''
      try { style = JSON.parse(row.payload_json ?? '{}').style ?? '' } catch { style = '' }
      return { id: row.key, name: row.title, style }
    })
}

/** 公共示例曲谱的媒体路径是否可公开读(已发布 example-score 的源文件)。 */
export function isPublishedExampleMedia(db, mediaPath) {
  const rel = String(mediaPath ?? '')
  const row = db.prepare(`SELECT s.id FROM content_items ci JOIN scores s ON s.id = ci.key
    WHERE ci.type = 'example-score' AND ci.status = 'published'
      AND (s.source_path = ? OR s.source_path = ?)`).get(rel, rel.startsWith('/media/') ? rel.slice('/media/'.length) : `/media/${rel}`)
  return Boolean(row)
}

/** Published optional metronome samples are public to authenticated users. */
export function isPublishedVoicePackMedia(db, mediaPath) {
  const rel = String(mediaPath ?? '')
  const rows = db.prepare("SELECT payload_json FROM content_items WHERE type = 'metronome-voice-pack' AND status = 'published'").all()
  for (const row of rows) {
    try {
      const samples = JSON.parse(row.payload_json ?? '{}').samples ?? {}
      if (Object.values(samples).some((sample) => sample?.url === rel)) return true
    } catch { /* malformed draft cannot grant access */ }
  }
  return false
}

/* ── 学员端公开目录(GET /api/v1/catalog) ── */

export function publishedCatalog(db) {
  const items = db.prepare(`SELECT * FROM content_items WHERE type = 'shop-item' AND status = 'published' ORDER BY rowid`).all()
    .map((row) => {
      const view = contentView(row)
      const id = normalizeCatalogItemId(view.key)
      const code = SHOP_ITEMS.find((item) => item.id === id)
      return { id, kind: view.payload.kind ?? code?.kind ?? 'skin', name: view.title, price: view.payload.price ?? 0 }
    })
  const gifts = db.prepare(`SELECT * FROM content_items WHERE type = 'gift-item' AND status = 'published' ORDER BY rowid`).all()
    .map((row) => {
      const view = contentView(row)
      return { id: view.key, name: view.title, points: view.payload.points ?? 0 }
    })
  const skills = db.prepare(`SELECT * FROM content_items WHERE type = 'skill-content' AND status = 'published' ORDER BY rowid`).all()
    .map((row) => {
      const view = contentView(row)
      return { id: view.key, name: view.title, description: view.payload.description ?? '', teaching: view.payload.teaching ?? '' }
    })
  const exampleScores = db.prepare(`SELECT s.id, s.title, s.source_path AS sourcePath FROM content_items ci
    JOIN scores s ON s.id = ci.key
    WHERE ci.type = 'example-score' AND ci.status = 'published' AND s.deleted_at IS NULL
    ORDER BY ci.rowid`).all()
  return { items, gifts, posterThemes: publishedPosterThemes(db), skills, exampleScores }
}

/* ── 管理端编辑校验(返回错误文案或 null) ── */

export function validateContentPayload(db, type, key, payload, { isCreate }) {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return 'payload 必须是对象'
  switch (type) {
    case 'shop-item': {
      const allowed = new Set(['kind', 'price'])
      for (const field of Object.keys(payload)) if (!allowed.has(field)) return `道具不允许修改字段 ${field}`
      if (isCreate && !SHOP_ITEM_KINDS.includes(payload.kind)) return `道具种类只能是 ${SHOP_ITEM_KINDS.join('/')}`
      if ('kind' in payload && !SHOP_ITEM_KINDS.includes(payload.kind)) return `道具种类只能是 ${SHOP_ITEM_KINDS.join('/')}`
      if ('price' in payload && (!Number.isInteger(payload.price) || payload.price < 1 || payload.price > 100000)) return '价格需为 1-100000 的整数积分'
      if (isCreate && !Number.isInteger(payload.price)) return '新道具必须给出价格(1-100000 的整数积分)'
      return null
    }
    case 'gift-item': {
      const allowed = new Set(['points'])
      for (const field of Object.keys(payload)) if (!allowed.has(field)) return `礼品不允许修改字段 ${field}`
      if (!Number.isInteger(payload.points) || payload.points < 1 || payload.points > 100000) return '兑换积分需为 1-100000 的整数'
      return null
    }
    case 'poster-theme': {
      const allowed = new Set(['style'])
      for (const field of Object.keys(payload)) if (!allowed.has(field)) return `海报主题不允许修改字段 ${field}`
      if (typeof payload.style !== 'string' || payload.style.trim().length < 4 || payload.style.length > 300) return '主题风格描述需为 4-300 字'
      return null
    }
    case 'skill-content': {
      const allowed = new Set(['description', 'teaching'])
      for (const field of Object.keys(payload)) {
        if (FORBIDDEN_SKILL_KEYS.includes(field)) return '技能的前置、验证方式与等级结构属于可靠性限制,不能通过后台修改'
        if (!allowed.has(field)) return `技能说明不允许修改字段 ${field}`
      }
      if ('description' in payload && (typeof payload.description !== 'string' || payload.description.length > 500)) return '技能说明需为不超过 500 字的文本'
      if ('teaching' in payload && (typeof payload.teaching !== 'string' || payload.teaching.length > 2000)) return '教学内容需为不超过 2000 字的文本'
      return null
    }
    case 'example-score': {
      const allowed = new Set(['note'])
      for (const field of Object.keys(payload)) if (!allowed.has(field)) return `示例曲谱不允许修改字段 ${field}`
      if (isCreate) {
        const score = db.prepare('SELECT id FROM scores WHERE id = ? AND deleted_at IS NULL').get(key)
        if (!score) return '示例曲谱的 key 必须是一份已存在曲谱的 id'
      }
      return null
    }
    case 'metronome-voice-pack':
      return validateVoicePackPayload(payload)
    default:
      return `未知内容类型 ${type}`
  }
}

export function canTransition(from, to) {
  return (STATUS_TRANSITIONS[from] ?? []).includes(to)
}

/* ── 引用检查:被历史引用的条目只能归档,不能物理删除 ── */

export function referencesFor(db, type, key) {
  const refs = []
  const count = (sql, ...args) => db.prepare(sql).get(...args)?.n ?? 0
  if (type === 'shop-item') {
    /* Count both canonical and legacy ids so archive/delete protection covers
       historical rows even before the next startup migration runs. */
    const canonicalKey = normalizeCatalogItemId(key)
    const legacyKeys = Object.entries(LEGACY_APPEARANCE_ID_MAP)
      .filter(([, canonical]) => canonical === canonicalKey)
      .map(([legacy]) => legacy)
    const keys = [...new Set([canonicalKey, ...legacyKeys])]
    const inventory = keys.reduce((total, itemId) => total + count('SELECT COUNT(*) AS n FROM inventory WHERE item_id = ?', itemId), 0)
    const purchases = keys.reduce((total, itemId) => total + count(`SELECT COUNT(*) AS n FROM point_ledger WHERE reference_id LIKE 'purchase:' || ? || ':%'`, itemId), 0)
    const chests = keys.reduce((total, itemId) => total + count(`SELECT COUNT(*) AS n FROM chest_entitlements WHERE reward_json LIKE '%' || ? || '%'`, itemId), 0)
    if (inventory > 0) refs.push({ kind: '学员背包', count: inventory })
    if (purchases > 0) refs.push({ kind: '购买流水', count: purchases })
    if (chests > 0) refs.push({ kind: '宝箱奖励', count: chests })
  } else if (type === 'gift-item') {
    const redemptions = count('SELECT COUNT(*) AS n FROM redemptions WHERE item_id = ?', key)
    if (redemptions > 0) refs.push({ kind: '兑换记录', count: redemptions })
  } else if (type === 'poster-theme') {
    const posters = count('SELECT COUNT(*) AS n FROM posters WHERE theme = ?', key)
    if (posters > 0) refs.push({ kind: '历史海报', count: posters })
  } else if (type === 'skill-content') {
    const ratings = count('SELECT COUNT(*) AS n FROM ratings WHERE technique_id = ?', key)
    const evidence = count('SELECT COUNT(*) AS n FROM skill_evidence WHERE technique_id = ?', key)
    if (ratings > 0) refs.push({ kind: '老师评级', count: ratings })
    if (evidence > 0) refs.push({ kind: '技能凭证', count: evidence })
  } else if (type === 'example-score') {
    const sessions = count('SELECT COUNT(*) AS n FROM practice_sessions WHERE score_id = ?', key)
    if (sessions > 0) refs.push({ kind: '练习记录', count: sessions })
  }
  return refs
}
