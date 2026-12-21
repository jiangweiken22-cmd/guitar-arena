/**
 * P2 角色库域逻辑(计划 §2 六默认角色 / §3 角色数据结构 / §4 自定义角色流程)。
 *
 * - 六默认角色固定存在,不随自定义删除;id 为 `用户id|default|模板键`(确定性,种子幂等)。
 * - ken 账号专属 legacy 花名册:一一女王主角 + 四位故事伙伴镜像入库(source='legacy'),
 *   六默认 IP 角色进候选区作备选;全部幂等 INSERT OR IGNORE,ken 现有数据一行不改。
 * - 提示词状态机 draft → confirmed → queued:未确认不得触发生成;确认后交给 generation 队列,
 *   角色 status='generating' 期间前端继续显示 fallback,绝不伪造生成成功。
 * - 换主角写 character_snapshots;历史内容快照不随新主角/新版本重渲染。
 */

import crypto from 'node:crypto'
import { SHOP_ITEMS } from './catalog.mjs'
import { nowIso } from './db.mjs'
import { BUILTIN_CHARACTER_FILES, enqueueGeneration, enqueueSkinGifAssembly, getGenerationLimits } from './generation.mjs'
import { AVATAR_REACTION_DETAIL, AVATAR_REACTION_VARIANTS, hashString } from './world-plan.mjs'

const SKIN_OUTFITS = {
  'skin-sun': 'golden starlight sparkles floating around the character, tiny glowing stars',
  'skin-rainbow-kitty': 'a cute rainbow kitty-ears headband and a rainbow fluffy tail accessory',
  'skin-moon': 'a cute glowing blue jellyfish hovering above the head like a soft hat',
  'skin-rainbow-cloud': 'a small white cloud floating above the head with a tiny rainbow',
  'skin-magic-note': 'golden music notes floating around the character',
  'skin-snowflake': 'an ice-blue snowflake hair clip and gentle snow sparkles',
  'skin-star-candy': 'a star-shaped candy hair accessory and candy-pink cheeks',
  'skin-crown': 'a small golden royal crown on the head',
  'skin-magic-wand': 'holding a golden starlight magic wand in one hand',
  'skin-crystal-gem': 'a sparkling crystal gem hair ornament with a soft gem glow',
  'skin-mini-ship': 'a tiny cute spaceship floating beside the head',
}

/** 每套只生一张锚定母版，再由本地脚本组装轻微呼吸 GIF；失败任务可原样重试。 */
export function ensureCustomSkinSuite(db, userId, character, now = nowIso()) {
  const templateId = character?.template_id ?? character?.templateId
  const builtin = ['default', 'legacy'].includes(character?.source) && !!BUILTIN_CHARACTER_FILES[templateId]
  if (!builtin && (character?.source !== 'custom' || !character.approved_asset_id)) return { queued: [], present: 0, total: 0 }
  // Published Pangda / Ken Queen suites already provide every GIF; other reviewed identities use their own reference.
  if ((character.source === 'default' && templateId === 'pangda')
    || (character.source === 'legacy' && templateId === 'yiyi-queen'
      && db.prepare('SELECT username FROM users WHERE id = ?').get(userId)?.username === 'ken')) return { queued: [], present: 0, total: 0 }
  if (getRoster(db, userId)?.activeProtagonistId !== character.id) return { queued: [], present: 0, total: 0 }
  const world = db.prepare('SELECT world_id FROM world_profiles WHERE user_id = ?').get(userId)
  const worldId = world?.world_id ?? 'character-roster'
  const version = character.approved_version ?? character.asset_version ?? character.assetVersion
  const ids = SHOP_ITEMS.filter((item) => item.kind === 'skin').map((item) => item.id)
  const rows = db.prepare(`SELECT id, variant, status, asset_path, user_id, world_id, character_id, generation_version, model_version FROM generated_assets
    WHERE user_id = ? AND world_id = ? AND character_id = ? AND generation_version = ? AND kind = 'skin'`)
    .all(userId, worldId, character.id, version)
  const masters = new Map(rows.filter((row) => String(row.variant).endsWith(':master')).map((row) => [row.variant, row]))
  const gifs = new Map(rows.filter((row) => String(row.variant).endsWith(':gif')).map((row) => [row.variant, row]))
  const queued = []
  /* A worker may have persisted a succeeded master immediately before a
     restart. Ensure its deterministic GIF assembly has a visible queue row;
     until that row succeeds the client must keep showing generating/missing. */
  for (const id of ids) {
    const master = masters.get(`${id}:master`)
    const gif = gifs.get(`${id}:gif`)
    if (master?.status === 'succeeded' && master.asset_path && !gif) {
      try {
        if (enqueueSkinGifAssembly(db, master, now).created) queued.push(id)
      } catch (error) {
        if (error?.code !== 'QUOTA_EXCEEDED') throw error
      }
    }
  }
  const failed = ids.map((id) => masters.get(`${id}:master`)).filter((row) => row?.status === 'failed')
  /* Failed masters already consumed a queue slot. Requeue them atomically when
     the protagonist is revisited; missing masters still require a full-suite
     reservation so no approval starts a partial collection. */
  for (const task of failed) {
    db.prepare(`UPDATE generated_assets SET status = 'queued', retry_count = retry_count + 1,
      error_code = NULL, error_message = NULL, finished_at = NULL, updated_at = ? WHERE id = ?`).run(now, task.id)
    queued.push(String(task.variant).replace(/:master$/, ''))
  }
  const missing = ids.filter((id) => !masters.has(`${id}:master`))
  const present = ids.filter((id) => {
    const gif = gifs.get(`${id}:gif`)
    return gif?.status === 'succeeded' && Boolean(gif.asset_path)
  }).length
  if (missing.length === 0) return { queued, present, total: ids.length }
  /* ponytail: reserve room for the whole suite before inserting any row;
     a daily cap must never turn one approval into an unreported half-suite. */
  const limits = getGenerationLimits(db)
  const dayStart = `${now.slice(0, 10)}T00:00:00.000Z`
  const monthStart = `${now.slice(0, 7)}-01T00:00:00.000Z`
  /* Derived skin GIF rows are local assembly work and do not consume the
     provider task quota; keep them out of this all-suite reservation count. */
  const todayCount = db.prepare(`SELECT COUNT(*) AS n FROM generated_assets
    WHERE user_id = ? AND created_at >= ?
      AND NOT (kind = 'skin' AND variant LIKE '%:gif')`).get(userId, dayStart).n
  const monthTokens = db.prepare('SELECT COALESCE(SUM(total_tokens), 0) AS n FROM kimi_calls WHERE user_id = ? AND created_at >= ?').get(userId, monthStart).n
  if (todayCount + missing.length > limits.dailyMaxTasks || monthTokens >= limits.monthlyTokenBudget) {
    return { queued: [], present, total: ids.length, blockedCode: 'QUOTA_EXCEEDED' }
  }
  for (const id of missing) {
    const outfit = SKIN_OUTFITS[id]
    if (!outfit) throw new Error(`Missing skin outfit: ${id}`)
    const snapshot = JSON.stringify({ description: outfit, slot: 'skin', contact: 'body', pose: 'standing front view, holding a wooden guitar, smiling', characterId: character.id, characterVersion: version })
    try {
      const { created } = enqueueGeneration(db, {
        userId, worldId, characterId: character.id, kind: 'skin', variant: `${id}:master`,
        generationVersion: version, promptHash: hashString(`${id}|${version}|${character.id}`),
        equipmentSnapshotJson: snapshot,
      }, { now })
      if (created) queued.push(id)
    } catch (error) {
      if (error?.code !== 'QUOTA_EXCEEDED') throw error
      return { queued, present: present + queued.length, total: ids.length, blockedCode: error.code }
    }
  }
  return { queued, present: present + queued.length, total: ids.length }
}

/* ── 计划 §2/§18:六默认角色模板(提示词按计划 §18 原文,固定不开放编辑) ── */

export const DEFAULT_CHARACTER_TEMPLATES = [
  {
    templateId: 'pangda',
    name: '胖哒',
    personality: '暖心鼓励队长',
    speciesOrType: '胖熊猫',
    clothing: '黄色卫衣',
    colorPalette: ['#F3B73F', '#293044'],
    favoriteElements: ['木吉他', '星星'],
    prompt: `生成原创吉他学习陪练角色“胖哒”。
胖胖的黑白熊猫，圆耳朵，温暖棕色眼睛，圆脸，黄色连帽卫衣，
小型木吉他背带，友好挥手，可靠、温柔、不批评用户。
高质量 3D 绘本角色，柔软毛绒质感，完整全身，透明背景，
正面三分之二视角，干净轮廓，柔和接触阴影。
禁止生成任何文字、Logo、水印或已有动画角色。`,
  },
  {
    templateId: 'momo',
    name: '墨墨',
    personality: '傲娇摇滚主音',
    speciesOrType: '黑兔',
    clothing: '紫色冷酷装',
    colorPalette: ['#7C5CBF', '#2A2438'],
    favoriteElements: ['电吉他', '舞台灯'],
    prompt: `生成原创角色“墨墨”。
黑色长耳兔，紫色街头连帽衫，冷淡半眯眼，紫色耳饰，
双手抱臂，带一点傲娇和摇滚主音气质。
高质量彩色 3D 绘本风，全身透明背景，保持角色比例统一。
禁止文字、Logo、水印、品牌和版权角色。`,
  },
  {
    templateId: 'lili',
    name: '栗栗',
    personality: '热血小教练',
    speciesOrType: '元气小熊',
    clothing: '绿色运动服',
    colorPalette: ['#30B879', '#8B5E3C'],
    favoriteElements: ['节拍器', '加油旗'],
    prompt: `生成原创角色“栗栗”。
元气棕色小熊，绿色运动发带，绿色运动外套，
握拳向前，眼神坚定，热血但友善，是帮助用户攻克难点的吉他教练。
高质量柔软 3D 绘本插画，全身透明背景。
禁止文字、Logo、水印和版权角色。`,
  },
  {
    templateId: 'aju',
    name: '阿橘',
    personality: '元气催练官',
    speciesOrType: '活力小狐狸',
    clothing: '蓝色运动服',
    colorPalette: ['#F08A3C', '#55A6D9'],
    favoriteElements: ['打卡日历', '朝阳'],
    prompt: `生成原创角色“阿橘”。
活力橙色小狐狸，大蓬松尾巴，蓝色运动夹克，小肩包，
一只爪子挥手，眼睛明亮，像每天提醒用户练琴的活泼伙伴。
高质量 3D 儿童绘本风，全身透明背景。
禁止文字、Logo、水印和版权角色。`,
  },
  {
    templateId: 'ameng',
    name: '阿蒙',
    personality: '好奇同桌',
    speciesOrType: '戴帽小青蛙',
    clothing: '黄色外套',
    colorPalette: ['#9BD35B', '#F3D23F'],
    favoriteElements: ['问号气泡', '音符'],
    prompt: `生成原创角色“阿蒙”。
好奇的浅绿色小青蛙，黄色帽子，黄色背心，
一只手摸下巴，睁大眼睛思考，像坐在旁边一起学习的同桌。
圆润、亲切、聪明，高质量 3D 绘本风，全身透明背景。
禁止文字、Logo、水印和版权角色。`,
  },
  {
    templateId: 'qiqi',
    name: '奇奇',
    personality: '捣蛋彩蛋制造者',
    speciesOrType: '调皮小浣熊',
    clothing: '紫色背带裤',
    colorPalette: ['#9B7ED9', '#4A4458'],
    favoriteElements: ['吉他拨片', '惊喜彩蛋'],
    prompt: `生成原创角色“奇奇”。
调皮的紫色小浣熊，淡紫色背带裤，大条纹尾巴，
露出恶作剧般的笑容，双手藏在身后，偷偷藏着一枚吉他拨片。
可爱、搞笑、不危险，高质量 3D 儿童绘本风，全身透明背景。
禁止文字、Logo、水印和版权角色。`,
  },

]

export const DEFAULT_PROTAGONIST_TEMPLATE_ID = 'pangda'

/** 计划 §2 硬性要求:ken 保留现有角色/世界/素材,不做旧数据覆盖迁移。
    ken 不再豁免空库:通过 ensureKenLegacyRoster 获得「一一女王主角 + 四伙伴 + 六默认候选」。 */
const DEFAULT_SEED_EXCLUDED_USERNAMES = new Set(['ken'])

/** 默认角色行 id:同一用户同一模板恒定,INSERT OR IGNORE 幂等。 */
export function defaultCharacterId(userId, templateId) {
  return `${userId}|default|${templateId}`
}

/* ── ken 专属 legacy 角色(一一女王与她的四位故事伙伴) ──
   ken 的主角/伙伴原本只存在于前端本机档案;为了让 ken 也能把六默认 IP 角色当备选,
   把 ken 现有舞台阵容镜像进角色库(source='legacy',固定不可删、不走生成流程),
   六默认角色进候选区。形象素材前端按角色原名取内置位图(encouragements.ts),
   服务端不持有素材引用,绝不覆盖 ken 任何既有数据。 */

export const LEGACY_CHARACTER_TEMPLATES = [
  {
    templateId: 'yiyi-queen',
    name: '一一女王',
    personality: '勇敢温柔的魔法女王',
    speciesOrType: '女王',
    clothing: '蓝色星星长裙',
    colorPalette: ['#7FB8F0', '#F3D23F'],
    favoriteElements: ['木吉他', '水晶城堡'],
  },
  {
    templateId: 'rainbow-kitty',
    name: '彩虹小猫',
    personality: '热情鼓励担当',
    speciesOrType: '彩虹小猫',
    clothing: '彩虹花纹',
    colorPalette: ['#F5A3C7', '#7FB8F0'],
    favoriteElements: ['彩虹桥', '星星'],
  },
  {
    templateId: 'phantom-kitty',
    name: '幻影小猫',
    personality: '傲娇智慧点评',
    speciesOrType: '幻影小猫',
    clothing: '深紫幻影披风',
    colorPalette: ['#7C5CBF', '#2A2438'],
    favoriteElements: ['月光', '穿墙术'],
  },
  {
    templateId: 'little-cloud',
    name: '小云云',
    personality: '温柔提醒小云',
    speciesOrType: '小云朵',
    clothing: '软绵白云裙',
    colorPalette: ['#A9D8F0', '#FFFFFF'],
    favoriteElements: ['云朵', '细雨'],
  },
  {
    templateId: 'messy-cloud',
    name: '乱糟糟',
    personality: '搞笑捣蛋担当',
    speciesOrType: '小雷云',
    clothing: '乱糟糟静电毛',
    colorPalette: ['#8E9BB5', '#F3D23F'],
    favoriteElements: ['闪电', '云上滑梯'],
  },
]

export const LEGACY_PROTAGONIST_TEMPLATE_ID = 'yiyi-queen'
const LEGACY_COMPANION_TEMPLATE_IDS = ['rainbow-kitty', 'phantom-kitty', 'little-cloud', 'messy-cloud']

/** legacy 角色行 id:同一用户同一模板恒定,INSERT OR IGNORE 幂等。 */
export function legacyCharacterId(userId, templateId) {
  return `${userId}|legacy|${templateId}`
}

/* ── 视图 ── */

function parseJsonArray(text) {
  try {
    const value = JSON.parse(text ?? '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function rosterView(row) {
  if (!row) return null
  return {
    userId: row.user_id,
    activeProtagonistId: row.active_protagonist_id ?? null,
    activeCompanionIds: parseJsonArray(row.active_companion_ids_json),
    candidateCharacterIds: parseJsonArray(row.candidate_character_ids_json),
    customCharacterIds: parseJsonArray(row.custom_character_ids_json),
    maxCustomCharacters: row.max_custom_characters,
    maxActiveCharacters: row.max_active_characters,
    updatedAt: row.updated_at,
  }
}

// Retire this built-in identity only; keep its rows/assets for historical works.
export function isRetiredCharacter(character) {
  return character?.source === 'default' && character.template_id === 'crystal-prince'
}
const AVAILABLE_CHARACTER_SQL = "NOT (source = 'default' AND COALESCE(template_id, '') = 'crystal-prince')"

export function getRoster(db, userId) {
  const roster = rosterView(db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId))
  if (!roster) return roster
  const retired = new Set(db.prepare("SELECT id FROM user_characters WHERE user_id = ? AND source = 'default' AND template_id = 'crystal-prince'").all(userId).map(row => row.id))
  if (!retired.size) return roster
  if (retired.has(roster.activeProtagonistId)) {
    roster.activeProtagonistId = db.prepare("SELECT id FROM user_characters WHERE user_id = ? AND source = 'default' AND template_id = 'pangda'").get(userId)?.id ?? null
  }
  for (const key of ['activeCompanionIds', 'candidateCharacterIds', 'customCharacterIds']) {
    roster[key] = roster[key].filter(id => !retired.has(id) && id !== roster.activeProtagonistId)
  }
  return roster
}

function findCharacter(db, userId, id) {
  return db.prepare(`SELECT * FROM user_characters WHERE id = ? AND user_id = ? AND ${AVAILABLE_CHARACTER_SQL}`).get(id, userId) ?? null
}

/** Count completed works by frozen identity only; never infer from names/current stage. */
export function characterAppearanceStats(db, userId, characterId) {
  if (!findCharacter(db, userId, characterId)) return null
  const stats = { characterId, total: 0, posters: 0, knowledgeCards: 0,
    roles: { protagonist: 0, companion: 0, guest: 0, other: 0 } }
  const count = (source, role) => {
    stats.total += 1
    stats[source] += 1
    stats.roles[['protagonist', 'companion', 'guest'].includes(role) ? role : 'other'] += 1
  }
  // ponytail: scan only this account's completed snapshots; index further if an account grows large.
  for (const row of db.prepare(`SELECT character_snapshot_json FROM poster_bundles
    WHERE user_id = ? AND character_id = ? AND status = 'generated'
      AND visual_asset_path IS NOT NULL AND TRIM(visual_asset_path) <> ''`).all(userId, characterId)) {
    try {
      const snapshot = JSON.parse(row.character_snapshot_json)
      if (snapshot?.characterId === characterId) count('posters', snapshot.role)
    } catch { /* A damaged snapshot cannot establish this character's appearance. */ }
  }
  for (const row of db.prepare(`SELECT character_snapshot_json FROM daily_knowledge_cards
    WHERE user_id = ? AND status = 'ready'
      AND image_asset_path IS NOT NULL AND TRIM(image_asset_path) <> ''`).all(userId)) {
    const snapshot = parseJsonArray(row.character_snapshot_json).find(character => character?.id === characterId)
    if (snapshot) count('knowledgeCards', snapshot.role)
  }
  return stats
}

/** 素材任务引用(approved/pending 共用):只暴露真实 succeeded 位图。
 * failed/queued 任务的 fallback 仅用于角色管理状态说明，不能作为已生成素材。 */
function assetRefOf(db, assetId, character, expectedVersion = null) {
  if (!assetId) return undefined
  /* ponytail: asset ids are opaque but database rows can be stale or tampered;
     bind every lookup to the owning account/character before exposing a path. */
  const task = db.prepare(`SELECT status, asset_path, error_code
    FROM generated_assets
    WHERE id = ? AND user_id = ? AND kind = 'character-base'
      AND (character_id = ? OR (character_id IS NULL AND variant = ?))
      AND status = 'succeeded'
      AND (? IS NULL OR generation_version = ?)`).get(
        assetId, character.user_id, character.id, character.id, expectedVersion, expectedVersion,
      )
  if (!task?.asset_path) return undefined
  return {
    status: task.status,
    assetPath: task.asset_path,
    errorCode: task.error_code ?? undefined,
  }
}

/** 角色卡片视图:出场状态以花名册为准;generation 附带当前素材任务状态(只读派生,不回写)。
    展示素材审批状态机(计划A §6):approvedAsset 是唯一可对外的生成图;
    pendingAsset 是生成成功但未经用户确认的新图,只在角色管理里展示待确认。 */
export function characterView(db, row, roster) {
  let stageStatus = 'candidate'
  if (roster?.activeProtagonistId === row.id) stageStatus = 'protagonist'
  else if (roster?.activeCompanionIds.includes(row.id)) stageStatus = 'companion'
  let generation
  if (row.idle_asset_id) {
      const task = db.prepare(`SELECT status, asset_path, fallback_path, error_code
        FROM generated_assets
        WHERE id = ? AND user_id = ? AND kind = 'character-base'
          AND (character_id = ? OR (character_id IS NULL AND variant = ?))`)
      .get(row.idle_asset_id, row.user_id, row.id, row.id)
    if (task) {
      generation = {
        status: task.status,
        assetPath: task.asset_path ?? undefined,
        fallbackPath: task.fallback_path ?? undefined,
        errorCode: task.error_code ?? undefined,
      }
    }
  }
  const approvedAsset = assetRefOf(db, row.approved_asset_id, row, row.approved_version ?? row.asset_version)
  const pendingAsset = assetRefOf(db, row.pending_asset_id, row, row.pending_version ?? row.asset_version)
  return {
    id: row.id,
    userId: row.user_id,
    source: row.source,
    templateId: row.template_id ?? undefined,
    name: row.name,
    role: row.role,
    personality: row.personality,
    speciesOrType: row.species_or_type,
    clothing: row.clothing,
    colorPalette: parseJsonArray(row.color_palette_json),
    favoriteElements: parseJsonArray(row.favorite_elements_json),
    customPrompt: row.custom_prompt ?? undefined,
    promptStatus: row.prompt_status,
    assetVersion: row.asset_version,
    status: row.status,
    idleAssetId: row.idle_asset_id ?? undefined,
    guitarAssetId: row.guitar_asset_id ?? undefined,
    reactionAssetIds: parseJsonArray(row.reaction_asset_ids_json),
    approvedAssetId: row.approved_asset_id ?? undefined,
    approvedVersion: row.approved_version ?? undefined,
    pendingAssetId: row.pending_asset_id ?? undefined,
    pendingVersion: row.pending_version ?? undefined,
    stageStatus,
    ...(generation ? { generation } : {}),
    ...(approvedAsset ? { approvedAsset } : {}),
    ...(pendingAsset ? { pendingAsset } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/**
 * 角色库列表(计划:角色库无限保存,角色管理需要分页/游标读取)。
 * 不传 options 时保持原行为:全量返回、无 nextCursor/total(teacher/presentation 等调用方不受影响)。
 * options.limit 为正整数时启用游标分页:按 (created_at, id) 升序稳定翻页,
 * cursor 为 base64url JSON `{c: created_at, i: id}`,非法 cursor 一律忽略从头开始;
 * 返回追加 nextCursor(还有下一页时为字符串,否则 null)与 total(该用户角色总数)。
 */
export function listCharacterViews(db, userId, options = {}) {
  const roster = getRoster(db, userId)
  const limit = Number.isInteger(options?.limit) && options.limit > 0
    ? Math.min(options.limit, 200)
    : null
  if (limit === null) {
    const rows = db.prepare(`SELECT * FROM user_characters WHERE user_id = ? AND ${AVAILABLE_CHARACTER_SQL} ORDER BY created_at, id`).all(userId)
    return { roster, characters: rows.map((row) => characterView(db, row, roster)) }
  }
  let cursor = null
  if (typeof options?.cursor === 'string' && options.cursor) {
    try {
      const parsed = JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8'))
      if (typeof parsed?.c === 'string' && typeof parsed?.i === 'string') cursor = parsed
    } catch {
      cursor = null
    }
  }
  const rows = cursor
    ? db.prepare(`SELECT * FROM user_characters
        WHERE user_id = ? AND ${AVAILABLE_CHARACTER_SQL} AND (created_at > ? OR (created_at = ? AND id > ?))
        ORDER BY created_at, id LIMIT ?`).all(userId, cursor.c, cursor.c, cursor.i, limit + 1)
    : db.prepare(`SELECT * FROM user_characters
        WHERE user_id = ? AND ${AVAILABLE_CHARACTER_SQL} ORDER BY created_at, id LIMIT ?`).all(userId, limit + 1)
  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const lastRow = pageRows[pageRows.length - 1]
  const nextCursor = hasMore && lastRow
    ? Buffer.from(JSON.stringify({ c: lastRow.created_at, i: lastRow.id }), 'utf8').toString('base64url')
    : null
  const total = db.prepare(`SELECT COUNT(*) AS n FROM user_characters WHERE user_id = ? AND ${AVAILABLE_CHARACTER_SQL}`).get(userId).n
  return {
    roster,
    characters: pageRows.map((row) => characterView(db, row, roster)),
    nextCursor,
    total,
  }
}

/* ── 默认角色种子 ── */

/**
 * 将新版本的固定角色并入已有花名册。
 *
 * 旧库可能已经有 roster 行,但候选 JSON 仍是空数组。这里只追加缺失的固定角色 ID;
 * 用户已有主角、配角、自定义角色和历史快照完全保留。只有没有 roster 的全新账号才
 * 使用 fallbackCompanionIds 建立初始舞台。
 */
function mergeRosterDefaults(db, userId, {
  fallbackProtagonistId = null,
  fallbackCompanionIds = [],
  defaultCandidateIds = [],
} = {}) {
  const characterRows = db.prepare(`SELECT id, source, role FROM user_characters WHERE user_id = ? AND ${AVAILABLE_CHARACTER_SQL} ORDER BY created_at, id`).all(userId)
  const existingCharacterIds = new Set(characterRows.map((row) => row.id))
  const customRowIds = characterRows.filter((row) => row.source === 'custom').map((row) => row.id)
  const unique = (values) => [...new Set((values ?? []).filter(Boolean))]
  const row = db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)
  const now = nowIso()

  if (!row) {
    const existingCustomProtagonist = characterRows.find((character) =>
      character.source === 'custom' && character.role === 'protagonist')?.id
    const protagonistId = existingCustomProtagonist
      ?? (fallbackProtagonistId && existingCharacterIds.has(fallbackProtagonistId) ? fallbackProtagonistId : null)
    const companions = unique(existingCustomProtagonist
      ? characterRows.filter((character) => character.source === 'custom' && character.role === 'companion').map((character) => character.id)
      : fallbackCompanionIds)
      .filter((id) => id !== protagonistId && existingCharacterIds.has(id))
      .slice(0, 5)
    const candidates = unique([...customRowIds, ...defaultCandidateIds, fallbackProtagonistId, ...fallbackCompanionIds])
      .filter((id) => id !== protagonistId && !companions.includes(id) && existingCharacterIds.has(id))
    const customIds = unique([existingCustomProtagonist, ...customRowIds]).filter(Boolean)
    /* max_custom_characters 记 NULL:自定义角色数量不设表内上限,由服务端资源与权限策略控制;
       max_active_characters 保持 6(舞台固定 1 主角 + 最多 5 配角)。 */
    db.prepare(`INSERT INTO character_rosters(
      user_id, active_protagonist_id, active_companion_ids_json, candidate_character_ids_json,
      custom_character_ids_json, max_custom_characters, max_active_characters, updated_at
    ) VALUES(?, ?, ?, ?, ?, NULL, 6, ?)`).run(
      userId, protagonistId, JSON.stringify(companions), JSON.stringify(candidates), JSON.stringify(customIds), now,
    )
    if (protagonistId) {
      db.prepare("UPDATE user_characters SET role = 'protagonist', updated_at = ? WHERE id = ? AND user_id = ?")
        .run(now, protagonistId, userId)
    }
    return
  }

  // Existing user data is authoritative. Only a wholly empty legacy row gets the old default stage.
  const rawCompanions = unique(parseJsonArray(row.active_companion_ids_json))
  const rawCandidates = unique(parseJsonArray(row.candidate_character_ids_json))
  const rawCustom = unique(parseJsonArray(row.custom_character_ids_json))
  const pristineRoster = !row.active_protagonist_id
    && rawCompanions.length === 0 && rawCandidates.length === 0 && rawCustom.length === 0
  const rememberedCustomProtagonist = characterRows.find((character) =>
    character.source === 'custom' && character.role === 'protagonist')?.id
  const currentProtagonist = row.active_protagonist_id && existingCharacterIds.has(row.active_protagonist_id)
    ? row.active_protagonist_id
    : (
      rememberedCustomProtagonist
      ?? (fallbackProtagonistId && existingCharacterIds.has(fallbackProtagonistId) ? fallbackProtagonistId : null)
      )
  const existingCandidates = rawCandidates
    .filter((id) => existingCharacterIds.has(id) && id !== currentProtagonist)
  const companions = rawCompanions
    .filter((id) => existingCharacterIds.has(id) && id !== currentProtagonist)
  if (pristineRoster && rememberedCustomProtagonist) {
    for (const id of characterRows
      .filter((character) => character.source === 'custom' && character.role === 'companion')
      .map((character) => character.id)) {
      if (id !== currentProtagonist && companions.length < (row.max_active_characters ?? 6) - 1) companions.push(id)
    }
  }
  /* 旧 Ken 空 roster 没有四伙伴 ID；只补「不在舞台也不在候选」的遗失行。
     用户主动移出的伙伴已在候选区，不会被重新拉回舞台。 */
  for (const id of pristineRoster && !rememberedCustomProtagonist ? unique(fallbackCompanionIds) : []) {
    if (id === currentProtagonist || !existingCharacterIds.has(id)
      || companions.includes(id) || existingCandidates.includes(id)) continue
    if (companions.length + 1 < (row.max_active_characters ?? 6)) companions.push(id)
    else existingCandidates.push(id)
  }
  const custom = unique([
    rememberedCustomProtagonist,
    ...rawCustom,
    ...customRowIds,
  ]).filter((id) => existingCharacterIds.has(id))
  const candidates = unique([
    ...existingCandidates,
    ...custom,
    ...defaultCandidateIds,
    ...(pristineRoster && !rememberedCustomProtagonist ? [] : [fallbackProtagonistId, ...fallbackCompanionIds]),
  ]).filter((id) => existingCharacterIds.has(id) && id !== currentProtagonist && !companions.includes(id))
  const changed = row.active_protagonist_id !== currentProtagonist
    || JSON.stringify(parseJsonArray(row.active_companion_ids_json)) !== JSON.stringify(companions)
    || JSON.stringify(parseJsonArray(row.candidate_character_ids_json)) !== JSON.stringify(candidates)
    || JSON.stringify(parseJsonArray(row.custom_character_ids_json)) !== JSON.stringify(custom)
  if (changed) {
    db.prepare(`UPDATE character_rosters
      SET active_protagonist_id = ?, active_companion_ids_json = ?, candidate_character_ids_json = ?,
          custom_character_ids_json = ?, updated_at = ? WHERE user_id = ?`).run(
      currentProtagonist, JSON.stringify(companions), JSON.stringify(candidates), JSON.stringify(custom), now, userId,
    )
  }

  // role is only a denormalized mirror for fixed rows; custom role/history is untouched.
  const fixedIds = unique([fallbackProtagonistId, ...fallbackCompanionIds, ...defaultCandidateIds])
  const updateRole = db.prepare("UPDATE user_characters SET role = ?, updated_at = ? WHERE id = ? AND user_id = ? AND source IN ('default', 'legacy') AND role <> ?")
  for (const id of fixedIds) {
    if (!id || !existingCharacterIds.has(id)) continue
    const role = id === currentProtagonist ? 'protagonist' : 'companion'
    updateRole.run(role, now, id, userId, role)
  }
}

/**
 * 确保学员拥有六默认角色与花名册(幂等,可随时调用):
 * - ken 走专属 legacy 花名册(见 ensureKenLegacyRoster),不种胖哒主角;
 * - 默认主角胖哒,其余五只进候选区;舞台配角初始为空,由用户自行上台;
 * - 默认角色 status='fallback'(Kimi 素材未生成前诚实显示占位),prompt_status='confirmed'。
 */
export function ensureDefaultCharacters(db, user) {
  if (!user?.id) return false
  if (DEFAULT_SEED_EXCLUDED_USERNAMES.has(user.username)) return ensureKenLegacyRoster(db, user)
  const now = nowIso()
  const insert = db.prepare(`INSERT OR IGNORE INTO user_characters(
      id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
      color_palette_json, favorite_elements_json, custom_prompt, prompt_status,
      asset_version, status, idle_asset_id, guitar_asset_id, reaction_asset_ids_json, created_at, updated_at
    ) VALUES(?, ?, 'default', ?, ?, 'companion', ?, ?, ?, ?, ?, ?, 'confirmed', 'v1', 'fallback', NULL, NULL, '[]', ?, ?)`)
  for (const template of DEFAULT_CHARACTER_TEMPLATES) {
    insert.run(
      defaultCharacterId(user.id, template.templateId), user.id, template.templateId, template.name,
      template.personality, template.speciesOrType, template.clothing,
      JSON.stringify(template.colorPalette), JSON.stringify(template.favoriteElements),
      template.prompt, now, now,
    )
  }
  const protagonistId = defaultCharacterId(user.id, DEFAULT_PROTAGONIST_TEMPLATE_ID)
  const candidateIds = DEFAULT_CHARACTER_TEMPLATES
    .filter((template) => template.templateId !== DEFAULT_PROTAGONIST_TEMPLATE_ID)
    .map((template) => defaultCharacterId(user.id, template.templateId))
  mergeRosterDefaults(db, user.id, {
    fallbackProtagonistId: protagonistId,
    defaultCandidateIds: [protagonistId, ...candidateIds],
  })
  return true
}

/**
 * ken 专属 legacy 花名册(幂等,可随时调用):
 * - 镜像 ken 现有舞台:一一女王主角 + 彩虹小猫/幻影小猫/小云云/乱糟糟四位舞台配角;
 * - 六默认 IP 角色进候选区,ken 可以把它们设为备选/换主角(用户需求);
 * - legacy 行 source='legacy'、custom_prompt=NULL(不走生成流程,形象由前端按名取内置位图);
 * - 全部 INSERT OR IGNORE,花名册已存在时一行不改,绝不覆盖 ken 的任何现有状态。
 */
export function ensureKenLegacyRoster(db, user) {
  if (!user?.id || user.username !== 'ken') return false
  const now = nowIso()
  const insert = db.prepare(`INSERT OR IGNORE INTO user_characters(
      id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
      color_palette_json, favorite_elements_json, custom_prompt, prompt_status,
      asset_version, status, idle_asset_id, guitar_asset_id, reaction_asset_ids_json, created_at, updated_at
    ) VALUES(?, ?, ?, ?, ?, 'companion', ?, ?, ?, ?, ?, NULL, 'confirmed', 'v1', 'fallback', NULL, NULL, '[]', ?, ?)`)
  for (const template of DEFAULT_CHARACTER_TEMPLATES) {
    insert.run(
      defaultCharacterId(user.id, template.templateId), user.id, 'default', template.templateId, template.name,
      template.personality, template.speciesOrType, template.clothing,
      JSON.stringify(template.colorPalette), JSON.stringify(template.favoriteElements), now, now,
    )
  }
  for (const template of LEGACY_CHARACTER_TEMPLATES) {
    insert.run(
      legacyCharacterId(user.id, template.templateId), user.id, 'legacy', template.templateId, template.name,
      template.personality, template.speciesOrType, template.clothing,
      JSON.stringify(template.colorPalette), JSON.stringify(template.favoriteElements), now, now,
    )
  }
  const protagonistId = legacyCharacterId(user.id, LEGACY_PROTAGONIST_TEMPLATE_ID)
  const companionIds = LEGACY_COMPANION_TEMPLATE_IDS.map((templateId) => legacyCharacterId(user.id, templateId))
  const candidateIds = DEFAULT_CHARACTER_TEMPLATES.map((template) => defaultCharacterId(user.id, template.templateId))
  mergeRosterDefaults(db, user.id, {
    fallbackProtagonistId: protagonistId,
    fallbackCompanionIds: companionIds,
    defaultCandidateIds: candidateIds,
  })
  return true
}

/* ── 自定义角色:草稿与提示词 ── */

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

function cleanString(value, maxLength) {
  return String(value ?? '').trim().slice(0, maxLength)
}

/**
 * 计划 §4:系统根据用户选择生成 Kimi 提示词(用户随后可查看并编辑,确认后才入队)。
 * 结尾带计划 §18 全局负面提示词要点:原创、无文字、无版权角色。
 */
export function buildCustomCharacterPrompt(input) {
  const lines = [
    `生成原创吉他学习陪练角色“${input.name}”。`,
    `${input.speciesOrType}，${input.clothing}，性格${input.personality}。`,
    `主色与辅助色:${input.colorPalette.join(' / ')}。`,
    `喜欢的吉他元素:${input.favoriteElements.length > 0 ? input.favoriteElements.join('、') : '木吉他'}。`,
  ]
  if (input.extraRequest) lines.push(`额外要求:${input.extraRequest}。`)
  lines.push(
    '高质量 3D 儿童绘本风，完整全身，透明背景，正面三分之二视角，干净轮廓，柔和接触阴影。',
    /* 20261019 线上实截发现 image-01-live 把「角色」画成多宫格设定图(雪球九宫格),
       显式双语禁止拼图/设定表/多姿势,并重复单体约束。 */
    '整幅画只画这一个角色、只画一个姿势、一个正面全身像。严禁画多宫格、角色设定表、多姿势拼图、分镜或多只同款角色。',
    'One single character only, one pose, full body, centered. No sprite sheet, no character sheet, no collage, no panels, no multiple copies.',
    '原创角色、原创世界、原创吉他学习产品视觉，不得复制任何动画片、游戏、品牌或影视角色。',
    '不要出现汉字、文字、字母、数字、Logo、水印、品牌标志。',
  )
  return lines.join('\n')
}

function validateDraftInput(body) {
  const name = cleanString(body.name, 24)
  if (!name) return { error: '给角色起个名字吧' }
  const speciesOrType = cleanString(body.speciesOrType, 24)
  if (!speciesOrType) return { error: '选一下角色是哪种小动物或人物吧' }
  const personality = cleanString(body.personality, 24)
  if (!personality) return { error: '选一下角色的性格吧' }
  const clothing = cleanString(body.clothing, 40)
  if (!clothing) return { error: '选一下角色的服装吧' }
  const colorPalette = Array.isArray(body.colorPalette) ? body.colorPalette.map((c) => cleanString(c, 7)) : []
  if (colorPalette.length < 1 || colorPalette.length > 6 || colorPalette.some((c) => !HEX_COLOR_RE.test(c))) {
    return { error: '主色与辅助色需要 1-6 个十六进制颜色' }
  }
  const favoriteElements = (Array.isArray(body.favoriteElements) ? body.favoriteElements : [])
    .map((element) => cleanString(element, 12)).filter(Boolean).slice(0, 8)
  const extraRequest = cleanString(body.extraRequest, 200)
  return { name, speciesOrType, personality, clothing, colorPalette, favoriteElements, extraRequest }
}

/**
 * POST /characters/draft:保存草稿 + 系统提示词,不入队任何生成任务(计划 §4:未确认不得调用 Kimi)。
 * 退出编辑页保存草稿即此语义;自定义角色数量由服务端资源与权限策略控制。
 */
export function createCustomDraft(db, userId, body) {
  const input = validateDraftInput(body ?? {})
  if (input.error) return { status: 400, body: { error: input.error } }
  const roster = getRoster(db, userId)
  const maxCustom = roster?.maxCustomCharacters
  const customCount = db.prepare("SELECT COUNT(*) AS n FROM user_characters WHERE user_id = ? AND source = 'custom'")
    .get(userId).n
  if (maxCustom !== null && maxCustom !== undefined && customCount >= maxCustom) {
    return { status: 409, body: { error: `最多可以创建 ${maxCustom} 个自定义角色，先删除一个再来吧` } }
  }
  const now = nowIso()
  const id = crypto.randomUUID()
  const prompt = buildCustomCharacterPrompt(input)
  db.prepare(`INSERT INTO user_characters(
      id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
      color_palette_json, favorite_elements_json, custom_prompt, prompt_status,
      asset_version, status, idle_asset_id, guitar_asset_id, reaction_asset_ids_json, created_at, updated_at
    ) VALUES(?, ?, 'custom', NULL, ?, 'companion', ?, ?, ?, ?, ?, ?, 'draft', 'v1', 'fallback', NULL, NULL, '[]', ?, ?)`)
    .run(id, userId, input.name, input.personality, input.speciesOrType, input.clothing,
      JSON.stringify(input.colorPalette), JSON.stringify(input.favoriteElements), prompt, now, now)
  // 自定义角色先进候选区,由用户决定上台/当主角;custom 名单同步登记
  if (roster) {
    const candidates = [...roster.candidateCharacterIds, id]
    const customs = [...roster.customCharacterIds, id]
    db.prepare('UPDATE character_rosters SET candidate_character_ids_json = ?, custom_character_ids_json = ?, updated_at = ? WHERE user_id = ?')
      .run(JSON.stringify(candidates), JSON.stringify(customs), now, userId)
  }
  const row = findCharacter(db, userId, id)
  return { status: 201, body: { character: characterView(db, row, getRoster(db, userId)) } }
}

/**
 * 角色素材入队:复用 generation 队列(kind='character-base',variant=角色行 id)。
 * 位图方案:队列按 kind 推导 webp 透明 1024×1024(formatSpecFor),本函数只管任务身份与提示词。
 * 用户还没有世界时,world_id 用固定桶 'character-roster'(generated_assets.world_id 非空约束)。
 */
function enqueueCharacterAsset(db, userId, character, prompt, now) {
  const world = db.prepare('SELECT world_id, generation_version FROM world_profiles WHERE user_id = ?').get(userId)
  return enqueueGeneration(db, {
    userId,
    worldId: world?.world_id ?? 'character-roster',
    characterId: character.id,
    kind: 'character-base',
    variant: character.id,
    generationVersion: character.asset_version,
    promptHash: hashString(prompt),
  }, { now })
}

/**
 * 已确认角色成为主角后幂等补齐 12 个专属动作任务。
 * 默认/legacy 角色已有发布静态素材时允许 CSS 动效回退；自定义角色必须有 approved
 * 身份锚点才生成衍生图，失败时仍显示当前角色静态图，绝不借用其他角色动作素材。
 */
function ensureReactionAssets(db, userId, character, now) {
  if (!character?.approved_asset_id) return []
  const world = db.prepare('SELECT world_id, generation_version FROM world_profiles WHERE user_id = ?').get(userId)
  const worldId = world?.world_id ?? 'character-roster'
  const generationVersion = character.approved_version ?? character.asset_version
  const taskIds = []
  for (const variant of AVATAR_REACTION_VARIANTS) {
    const detail = AVATAR_REACTION_DETAIL[variant]
    const prompt = [
      character.custom_prompt,
      detail,
      'Use the approved character image as the only identity reference. Keep face, body, colors, outfit and proportions unchanged.',
      'Character only, full body, transparent background, no text, no logo, no unrelated objects.',
    ].filter(Boolean).join('\n')
    try {
      const { task } = enqueueGeneration(db, {
        userId,
        worldId,
        characterId: character.id,
        kind: 'avatar-reaction',
        variant,
        generationVersion,
        promptHash: hashString(prompt),
        equipmentSnapshotJson: detail,
      }, { now })
      if (task?.id) taskIds.push(task.id)
    } catch {
      // ponytail: reaction art is optional; the approved static character remains usable.
    }
  }
  if (taskIds.length > 0) {
    try {
      db.prepare('UPDATE user_characters SET reaction_asset_ids_json = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .run(JSON.stringify(taskIds), now, character.id, userId)
    } catch {
      // The derived task index must never invalidate approval or protagonist switching.
    }
  }
  return taskIds
}

/**
 * POST /characters/:id/confirm-generation:draft → confirmed → queued。
 * 只有确认提示词后才入队;body.prompt 可携带用户编辑后的提示词(提示词必须可编辑,计划 §4)。
 */
export function confirmCharacterGeneration(db, userId, characterId, body) {
  const character = findCharacter(db, userId, characterId)
  if (!character) return { status: 404, body: { error: '角色不存在' } }
  if (character.prompt_status !== 'draft') {
    return { status: 409, body: { error: '提示词已经确认过了，素材正在排队或生成中' } }
  }
  let prompt = character.custom_prompt ?? ''
  if (body?.prompt !== undefined) {
    const edited = cleanString(body.prompt, 1000)
    if (edited.length < 10) return { status: 400, body: { error: '提示词至少 10 个字，描述一下角色长什么样吧' } }
    prompt = edited
  }
  if (!prompt) return { status: 400, body: { error: '提示词为空，先描述一下角色吧' } }
  const now = nowIso()
  const { task } = enqueueCharacterAsset(db, userId, character, prompt, now)
  /* 新一轮生成入队:清空旧 pending(上一轮未确认的新图被取代,绝不残留待确认态) */
  db.prepare(`UPDATE user_characters
    SET custom_prompt = ?, prompt_status = 'queued', status = 'generating', idle_asset_id = ?,
        pending_asset_id = NULL, pending_version = NULL, updated_at = ?
    WHERE id = ?`).run(prompt, task.id, now, character.id)
  const row = findCharacter(db, userId, characterId)
  return { status: 200, body: { character: characterView(db, row, getRoster(db, userId)), taskId: task.id } }
}

/* ── 快照(计划 §3:历史内容冻结角色版本,换主角后不重渲染) ── */

/** 写一条角色快照;历史内容只冻结已批准且成功的素材,未确认/占位素材保持 null。 */
export function writeCharacterSnapshot(db, userId, character, role) {
  let assetUrl = null
  if (character.approved_asset_id) {
    const task = db.prepare(`SELECT asset_path FROM generated_assets
      WHERE id = ? AND user_id = ? AND kind = 'character-base'
        AND status = 'succeeded'
        AND (character_id = ? OR (character_id IS NULL AND variant = ?))
        AND generation_version = ?`)
      .get(character.approved_asset_id, userId, character.id, character.id, character.approved_version ?? character.asset_version)
    if (task?.asset_path) assetUrl = `/media/${task.asset_path}`
  }
  db.prepare(`INSERT INTO character_snapshots(
      id, user_id, character_id, character_version, name, role, asset_url, created_at
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      crypto.randomUUID(), userId, character.id,
      character.approved_version ?? character.asset_version,
      character.name, role, assetUrl, nowIso(),
    )
}

/* ── 花名册操作:设为主角 / 设为配角(上台、移出舞台) ── */

function saveRoster(db, roster, now) {
  db.prepare(`UPDATE character_rosters
    SET active_protagonist_id = ?, active_companion_ids_json = ?, candidate_character_ids_json = ?,
        custom_character_ids_json = ?, updated_at = ?
    WHERE user_id = ?`)
    .run(roster.activeProtagonistId, JSON.stringify(roster.activeCompanionIds),
      JSON.stringify(roster.candidateCharacterIds), JSON.stringify(roster.customCharacterIds),
      now, roster.userId)
}

/**
 * POST /characters/:id/set-protagonist:任一配角/候选可升主角(计划 §4);
 * 旧主角回候选区不消失;写新主角快照;已主角时幂等返回。
 */
export function setProtagonist(db, userId, characterId) {
  const character = findCharacter(db, userId, characterId)
  if (!character) return { status: 404, body: { error: '角色不存在' } }
  const roster = getRoster(db, userId)
  if (!roster) return { status: 409, body: { error: '角色花名册还没有准备好' } }
  if (roster.activeProtagonistId === characterId) {
    ensureReactionAssets(db, userId, character, nowIso())
    ensureCustomSkinSuite(db, userId, character)
    return { status: 200, body: { character: characterView(db, character, roster), roster } }
  }
  const now = nowIso()
  const oldProtagonistId = roster.activeProtagonistId
  roster.activeCompanionIds = roster.activeCompanionIds.filter((id) => id !== characterId)
  roster.candidateCharacterIds = roster.candidateCharacterIds.filter((id) => id !== characterId)
  if (oldProtagonistId && findCharacter(db, userId, oldProtagonistId)) {
    roster.candidateCharacterIds = [oldProtagonistId, ...roster.candidateCharacterIds]
  }
  roster.activeProtagonistId = characterId
  saveRoster(db, roster, now)
  db.prepare("UPDATE user_characters SET role = 'protagonist', updated_at = ? WHERE id = ?").run(now, characterId)
  if (oldProtagonistId) {
    db.prepare("UPDATE user_characters SET role = 'companion', updated_at = ? WHERE id = ?").run(now, oldProtagonistId)
  }
  writeCharacterSnapshot(db, userId, character, 'protagonist')
  ensureReactionAssets(db, userId, character, now)
  ensureCustomSkinSuite(db, userId, character, now)
  const row = findCharacter(db, userId, characterId)
  return { status: 200, body: { character: characterView(db, row, getRoster(db, userId)), roster: getRoster(db, userId) } }
}

/**
 * POST /characters/:id/set-companion:body.active=true(默认) 候选 → 舞台配角;
 * body.active=false 配角 → 候选区(「移出舞台」,候选区角色不消失)。
 * 舞台最多 max_active_characters=6 个出场角色(1 主角 + 最多 5 配角)。
 */
export function setCompanion(db, userId, characterId, body) {
  const character = findCharacter(db, userId, characterId)
  if (!character) return { status: 404, body: { error: '角色不存在' } }
  const roster = getRoster(db, userId)
  if (!roster) return { status: 409, body: { error: '角色花名册还没有准备好' } }
  const active = body?.active !== false
  if (roster.activeProtagonistId === characterId) {
    return { status: 409, body: { error: '主角已经在舞台上啦，先换一个主角再调整吧' } }
  }
  const now = nowIso()
  if (active) {
    if (!roster.activeCompanionIds.includes(characterId)) {
      if (roster.activeCompanionIds.length + 1 >= roster.maxActiveCharacters) {
        return { status: 409, body: { error: `舞台最多 ${roster.maxActiveCharacters} 个出场角色，先移出一个吧` } }
      }
      roster.candidateCharacterIds = roster.candidateCharacterIds.filter((id) => id !== characterId)
      roster.activeCompanionIds = [...roster.activeCompanionIds, characterId]
      saveRoster(db, roster, now)
    }
  } else if (roster.activeCompanionIds.includes(characterId)) {
    roster.activeCompanionIds = roster.activeCompanionIds.filter((id) => id !== characterId)
    roster.candidateCharacterIds = [characterId, ...roster.candidateCharacterIds]
    saveRoster(db, roster, now)
  }
  const row = findCharacter(db, userId, characterId)
  /* Custom companions also need the same practice-adventure pack as a
     protagonist.  Approval may happen immediately before this placement
     during onboarding, so enqueue only after the row is known to be approved;
     defaults/legacy characters continue to use their static/CSS fallback. */
  if (active && row?.source === 'custom' && row.approved_asset_id) ensureReactionAssets(db, userId, row, now)
  return { status: 200, body: { character: characterView(db, row, getRoster(db, userId)), roster: getRoster(db, userId) } }
}

/* ── 重新生成 / 删除 ── */

/**
 * POST /characters/:id/regenerate:asset_version v1→v2 后重新入队(生成失败可重试同语义)。
 * 自定义角色必须先确认提示词(计划 §4);旧版本素材与历史快照保留不覆盖。
 */
export function regenerateCharacter(db, userId, characterId) {
  const character = findCharacter(db, userId, characterId)
  if (!character) return { status: 404, body: { error: '角色不存在' } }
  if (character.prompt_status === 'draft') {
    return { status: 409, body: { error: '先确认提示词，再开始生成吧' } }
  }
  const prompt = character.custom_prompt ?? ''
  if (!prompt) return { status: 409, body: { error: '这个角色还没有提示词，先确认提示词吧' } }
  const now = nowIso()
  const current = Number.parseInt(String(character.asset_version).replace(/^v/, ''), 10)
  const nextVersion = `v${(Number.isFinite(current) ? current : 1) + 1}`
  const { task } = enqueueCharacterAsset(db, userId, { ...character, asset_version: nextVersion }, prompt, now)
  /* 重新生成入队:approved 保留继续展示,旧 pending 被新任务取代清空 */
  db.prepare(`UPDATE user_characters
    SET asset_version = ?, prompt_status = 'queued', status = 'generating', idle_asset_id = ?,
        pending_asset_id = NULL, pending_version = NULL, updated_at = ?
    WHERE id = ?`).run(nextVersion, task.id, now, character.id)
  const row = findCharacter(db, userId, characterId)
  return { status: 200, body: { character: characterView(db, row, getRoster(db, userId)), taskId: task.id } }
}

/* ── 素材审批状态机(计划A §6 / 计划B §11) ──
   生成任务成功后由 generation 队列把结果写入 pending_*(不直接生效);
   approve:pending → approved 并清 pending;reject:仅清 pending,保留旧 approved。
   只有 approved 图才进入首页/海报/漫画/展示台/对话。 */

/**
 * POST /characters/:id/approve-asset:用户确认当前 pending 新形象。
 * 无 pending 时 409(诚实,不伪造「已确认」);确认后角色 status 镜像为 ready。
 */
export function approveAsset(db, userId, characterId) {
  const character = findCharacter(db, userId, characterId)
  if (!character) return { status: 404, body: { error: '角色不存在' } }
  if (!character.pending_asset_id) {
    return { status: 409, body: { error: '现在没有待确认的新形象，生成完成后再来看看吧' } }
  }
  const now = nowIso()
  db.prepare(`UPDATE user_characters
    SET approved_asset_id = ?, approved_version = ?, pending_asset_id = NULL, pending_version = NULL,
        status = 'ready', updated_at = ?
    WHERE id = ?`)
    .run(character.pending_asset_id, character.pending_version ?? character.asset_version, now, character.id)
  const row = findCharacter(db, userId, characterId)
  const roster = getRoster(db, userId)
  if (roster && (roster.activeProtagonistId === characterId || roster.activeCompanionIds.includes(characterId))) {
    ensureReactionAssets(db, userId, row, now)
    if (roster.activeProtagonistId === characterId) ensureCustomSkinSuite(db, userId, row, now)
  }
  return { status: 200, body: { character: characterView(db, findCharacter(db, userId, characterId), roster) } }
}

/**
 * POST /characters/:id/reject-asset:暂不使用当前 pending 新形象。
 * 仅清 pending,旧 approved 保留继续展示;无 pending 时 409。
 */
export function rejectAsset(db, userId, characterId) {
  const character = findCharacter(db, userId, characterId)
  if (!character) return { status: 404, body: { error: '角色不存在' } }
  if (!character.pending_asset_id) {
    return { status: 409, body: { error: '现在没有待确认的新形象' } }
  }
  const now = nowIso()
  const nextStatus = character.approved_asset_id ? 'ready' : 'fallback'
  db.prepare(`UPDATE user_characters
    SET pending_asset_id = NULL, pending_version = NULL, status = ?, updated_at = ?
    WHERE id = ?`).run(nextStatus, now, character.id)
  const row = findCharacter(db, userId, characterId)
  return { status: 200, body: { character: characterView(db, row, getRoster(db, userId)) } }
}

/* ── 统一角色展示数据(GET /api/v1/presentation,计划 §5) ──
   聚合花名册与 world_profiles:首页/海报/漫画/展示台/对话只从这里读主角与小队,
   生成图一律取 approved;无花名册(如 ken)时 activeProtagonist 为 null,
   调用方回退本机世界档案,绝不改动 ken 任何数据。 */

/**
 * 统一角色展示数据:
 * - activeProtagonist / activeCompanions / candidateCharacters:花名册序的 characterView;
 * - selectedScene:world_profiles 派生的当前世界场景(主题/风格/主色),无世界为 null;
 * - approvedAsset:当前主角的已确认展示素材(assetPath 经 /media/ 取用),未确认为 null。
 */
export function buildPresentation(db, userId) {
  const roster = getRoster(db, userId)
  const rows = db.prepare(`SELECT * FROM user_characters WHERE user_id = ? AND ${AVAILABLE_CHARACTER_SQL} ORDER BY created_at, id`).all(userId)
  const byId = new Map(rows.map((row) => [row.id, row]))
  const viewOf = (id) => {
    const row = id ? byId.get(id) : null
    return row ? characterView(db, row, roster) : null
  }
  const activeProtagonist = viewOf(roster?.activeProtagonistId)
  const activeCompanions = (roster?.activeCompanionIds ?? []).map(viewOf).filter(Boolean)
  const candidateCharacters = (roster?.candidateCharacterIds ?? []).map(viewOf).filter(Boolean)
  const worldRow = db.prepare('SELECT world_id, profile_json FROM world_profiles WHERE user_id = ?').get(userId)
  let selectedScene = null
  if (worldRow) {
    let worldProfile = null
    try { worldProfile = JSON.parse(worldRow.profile_json)?.world ?? null } catch { worldProfile = null }
    selectedScene = {
      worldId: worldRow.world_id,
      theme: worldProfile?.theme ?? undefined,
      style: worldProfile?.style ?? undefined,
      primaryColor: worldProfile?.primaryColor ?? undefined,
      secondaryColor: worldProfile?.secondaryColor ?? undefined,
    }
  }
  let approvedAsset = null
  const protagonistRow = roster?.activeProtagonistId ? byId.get(roster.activeProtagonistId) : null
  if (protagonistRow?.approved_asset_id) {
    /* 对外展示与历史衍生内容只允许成功落盘的 approved 位图；
       失败任务的 fallback 仅供角色管理解释错误，不能冒充当前形象。 */
    const task = db.prepare(`SELECT asset_path FROM generated_assets
      WHERE id = ? AND user_id = ? AND kind = 'character-base'
        AND status = 'succeeded'
        AND (character_id = ? OR (character_id IS NULL AND variant = ?))
        AND generation_version = ?`)
      .get(protagonistRow.approved_asset_id, userId, protagonistRow.id, protagonistRow.id, protagonistRow.approved_version ?? protagonistRow.asset_version)
    const assetPath = task?.asset_path ?? null
    if (assetPath) {
      approvedAsset = {
        characterId: protagonistRow.id,
        assetId: protagonistRow.approved_asset_id,
        version: protagonistRow.approved_version ?? protagonistRow.asset_version,
        assetPath,
        assetUrl: `/media/${assetPath}`,
      }
    }
  }
  return { roster, activeProtagonist, activeCompanions, candidateCharacters, selectedScene, approvedAsset }
}

/**
 * DELETE /characters/:id(计划 §4 强制规则;二次确认由前端完成):
 * - 默认角色与 legacy 角色不可删(默认角色库与 ken 的既有舞台阵容固定存在);
 * - 当前主角不可删,须先切换主角;
 * - 删除自定义角色只移出花名册与角色行,历史快照保留;默认角色始终在候选区不消失。
 */
export function deleteCharacter(db, userId, characterId) {
  const character = findCharacter(db, userId, characterId)
  if (!character) return { status: 404, body: { error: '角色不存在' } }
  if (character.source !== 'custom') {
    return { status: 409, body: { error: '默认角色会一直陪着大家，不能删除哦' } }
  }
  const roster = getRoster(db, userId)
  if (roster?.activeProtagonistId === characterId) {
    return { status: 409, body: { error: '当前主角不能直接删除，先换一个新主角吧' } }
  }
  const now = nowIso()
  if (roster) {
    roster.activeCompanionIds = roster.activeCompanionIds.filter((id) => id !== characterId)
    roster.candidateCharacterIds = roster.candidateCharacterIds.filter((id) => id !== characterId)
    roster.customCharacterIds = roster.customCharacterIds.filter((id) => id !== characterId)
    saveRoster(db, roster, now)
  }
  db.prepare('DELETE FROM user_characters WHERE id = ? AND user_id = ?').run(characterId, userId)
  return { status: 200, body: { ok: true, deletedId: characterId, roster: getRoster(db, userId) } }
}

/**
 * PATCH /characters/:id(原型 30 角色编辑域;审查修复):
 * - 仅自定义角色可编辑 名字/性格(职责)/服装/配色/喜欢元素;
 *   default 与 legacy 是固定角色,409 诚实文案,不假装可改;
 * - 逐字段校验复用 validateDraftInput 口径(长度/1-6 个十六进制颜色/元素 ≤8 个);
 *   只更新传入的字段,未传字段保持原值;
 * - 形象素材与提示词不随资料改动(改形象走「重新生成」),asset_version 不递增。
 */
export function updateCustomCharacter(db, userId, characterId, body) {
  const character = findCharacter(db, userId, characterId)
  if (!character) return { status: 404, body: { error: '角色不存在' } }
  if (character.source !== 'custom') {
    return { status: 409, body: { error: '固定角色不能编辑哦，可以在「添加伙伴」里创建一个专属角色' } }
  }
  const input = body ?? {}
  const patch = {}
  if (input.name !== undefined) {
    const name = cleanString(input.name, 24)
    if (!name) return { status: 400, body: { error: '给角色起个名字吧' } }
    patch.name = name
  }
  if (input.personality !== undefined) {
    const personality = cleanString(input.personality, 24)
    if (!personality) return { status: 400, body: { error: '选一下角色的性格吧' } }
    patch.personality = personality
  }
  if (input.clothing !== undefined) {
    const clothing = cleanString(input.clothing, 40)
    if (!clothing) return { status: 400, body: { error: '选一下角色的服装吧' } }
    patch.clothing = clothing
  }
  if (input.colorPalette !== undefined) {
    const colorPalette = Array.isArray(input.colorPalette) ? input.colorPalette.map((color) => cleanString(color, 7)) : []
    if (colorPalette.length < 1 || colorPalette.length > 6 || colorPalette.some((color) => !HEX_COLOR_RE.test(color))) {
      return { status: 400, body: { error: '主色与辅助色需要 1-6 个十六进制颜色' } }
    }
    patch.colorPalette = colorPalette
  }
  if (input.favoriteElements !== undefined) {
    patch.favoriteElements = (Array.isArray(input.favoriteElements) ? input.favoriteElements : [])
      .map((element) => cleanString(element, 12)).filter(Boolean).slice(0, 8)
  }
  if (Object.keys(patch).length === 0) {
    return { status: 400, body: { error: '没有要修改的内容' } }
  }
  const now = nowIso()
  db.prepare(`UPDATE user_characters
    SET name = ?, personality = ?, clothing = ?, color_palette_json = ?, favorite_elements_json = ?, updated_at = ?
    WHERE id = ? AND user_id = ?`)
    .run(
      patch.name ?? character.name,
      patch.personality ?? character.personality,
      patch.clothing ?? character.clothing,
      patch.colorPalette ? JSON.stringify(patch.colorPalette) : character.color_palette_json,
      patch.favoriteElements ? JSON.stringify(patch.favoriteElements) : character.favorite_elements_json,
      now, characterId, userId,
    )
  const row = findCharacter(db, userId, characterId)
  return { status: 200, body: { character: characterView(db, row, getRoster(db, userId)) } }
}
