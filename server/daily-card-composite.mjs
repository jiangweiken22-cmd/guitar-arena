/** Approved artwork only; source identity is frozen before any background call. */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
import { PNG } from 'pngjs'
import { drawRgba } from './rgba-composite.mjs'

export const DAILY_CARD_COMPOSITOR_VERSION = 'rgba-grounded-cast-v2'
export const DAILY_CARD_GROUNDING_VERSION = 'observed-continuous-ground-band-v1'
export const DAILY_CARD_CHARACTER_ASSET_DIR = fileURLToPath(new URL('./assets/daily-card-characters/', import.meta.url))
export const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const fail = (message, code = 'DAILY_CARD_CHARACTER_ASSET_UNAVAILABLE') => Object.assign(new Error(message), { code })

export function readContainedFile(root, relative) {
  if (!relative || path.isAbsolute(relative) || relative.includes('\\') || relative.split('/').some((part) => !part || part === '..' || part === '.')) throw fail('知识卡素材路径不合法')
  const realRoot = fs.realpathSync(root)
  const full = path.resolve(realRoot, relative)
  if (!full.startsWith(realRoot + path.sep) || fs.realpathSync(full) !== full || !fs.statSync(full).isFile()) throw fail('知识卡素材路径超出目录或包含链接')
  return fs.readFileSync(full)
}

export function writeCardMedia(root, relative, bytes) {
  const full = path.resolve(root, relative)
  if (!relative || path.isAbsolute(relative) || relative.includes('\\') || relative.split('/').some((part) => !part || part === '..' || part === '.') || !full.startsWith(path.resolve(root) + path.sep)) throw fail('知识卡写入路径不合法')
  fs.mkdirSync(root, { recursive: true })
  const realRoot = fs.realpathSync(root)
  let current = path.resolve(root)
  for (const segment of relative.split('/').slice(0, -1)) {
    current = path.join(current, segment)
    if (!fs.existsSync(current)) fs.mkdirSync(current)
    if (fs.lstatSync(current).isSymbolicLink() || fs.realpathSync(current) !== path.join(realRoot, path.relative(path.resolve(root), current))) throw fail('知识卡写入目录包含链接')
  }
  if (fs.lstatSync(full, { throwIfNoEntry: false })?.isSymbolicLink()) throw fail('知识卡写入文件包含链接')
  const temporary = `${full}.${crypto.randomUUID()}.tmp`
  try { fs.writeFileSync(temporary, bytes, { flag: 'wx' }); fs.renameSync(temporary, full) }
  finally { fs.rmSync(temporary, { force: true }) }
  return relative
}

export function transparentPng(bytes) {
  // Bound allocation before pngjs; JPEG/opaque approvals need explicit asset preparation.
  if (bytes.length > 32_000_000 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw fail('角色需要已审核透明 PNG 素材')
  if (bytes.length < 33) throw fail('角色 PNG 文件不完整')
  const width = bytes.readUInt32BE(16); const height = bytes.readUInt32BE(20)
  if (!width || !height || width * height > 16_000_000) throw fail('角色素材像素尺寸超限')
  let image
  try {
    const chunks = []
    for (let offset = 8; offset < bytes.length;) {
      if (offset + 12 > bytes.length) throw new Error('truncated PNG')
      const length = bytes.readUInt32BE(offset)
      if (offset + length + 12 > bytes.length) throw new Error('truncated PNG')
      if (bytes.toString('ascii', offset + 4, offset + 8) === 'IDAT') chunks.push(bytes.subarray(offset + 8, offset + 8 + length))
      offset += length + 12
    }
    inflateSync(Buffer.concat(chunks), { maxOutputLength: width * height * 8 + height * 8 + 1024 })
    image = PNG.sync.read(bytes, { checkCRC: true })
  } catch { throw fail('角色 PNG 素材无法完整解码') }
  let minX = width; let minY = height; let maxX = -1; let maxY = -1; let transparent = false
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const alpha = image.data[(y * width + x) * 4 + 3]
    if (!alpha) { transparent = true; continue }
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y)
  }
  if (!transparent || maxX < minX || maxY < minY) throw fail('角色素材未准备好透明完整立绘')
  return { image, bounds: [minX, minY, maxX + 1, maxY + 1] }
}

function builtinEntry(character, user, seed, options) {
  const manifest = JSON.parse(readContainedFile(options.characterAssetDir ?? DAILY_CARD_CHARACTER_ASSET_DIR, 'manifest.json'))
  const candidates = manifest.entries.filter((entry) => entry.templateId === character.templateId
    && entry.characterVersion === character.characterVersion && entry.reviewStatus === 'approved-existing-builtin'
    && (entry.access === 'shared' || (entry.access === 'ken' && user?.username === 'ken')))
  // Existing reaction cutouts have internal alpha holes; only complete bases pass visual review.
  return candidates.find((entry) => entry.pose === 'base')
}

/** Freeze the exact approved source, never the current roster at retry time. */
export function freezeDailyCardCast(db, userId, characters, seed, options = {}) {
  const user = db.prepare('SELECT username FROM users WHERE id = ?').get(userId)
  return characters.map((character) => {
    if (character.renderRef) {
      const ref = character.renderRef
      if (ref.ownerId !== userId || ref.characterId !== character.id || ref.characterVersion !== character.characterVersion
        || (ref.source === 'approved-character-base' && ref.assetId !== character.approvedAssetId)) throw fail('角色合成快照身份不匹配')
      if (ref.source === 'reviewed-builtin') {
        const manifest = JSON.parse(readContainedFile(options.characterAssetDir ?? DAILY_CARD_CHARACTER_ASSET_DIR, 'manifest.json'))
        const entry = manifest.entries.find((item) => item.file === ref.file
          && item.templateId === character.templateId && item.characterVersion === character.characterVersion
          && item.reviewStatus === 'approved-existing-builtin'
          && (item.access === 'shared' || (item.access === 'ken' && user?.username === 'ken')))
        if (!entry) throw fail('冻结内置素材的身份或访问权限不匹配')
        if (entry.sha256 !== ref.sha256) throw fail('冻结内置角色素材哈希不匹配', 'DAILY_CARD_CHARACTER_HASH_MISMATCH')
      }
      return character
    }
    if (character.renderError) throw fail('打卡时角色审核素材未能冻结，请补齐素材后领取下一张知识卡', character.renderError)
    let ref
    if (character.approvedAssetId) {
      const asset = db.prepare(`SELECT * FROM generated_assets WHERE id = ? AND user_id = ?
        AND kind = 'character-base' AND status = 'succeeded' AND generation_version = ?
        AND (character_id = ? OR (character_id IS NULL AND variant = ?))`)
        .get(character.approvedAssetId, userId, character.characterVersion, character.id, character.id)
      if (!asset?.asset_path || asset.asset_path.split('/')[0] !== userId) throw fail('找不到此角色已冻结版本的审核素材')
      const bytes = readContainedFile(options.mediaRoot, asset.asset_path)
      const { bounds, image } = transparentPng(bytes)
      ref = { source: 'approved-character-base', assetId: asset.id, assetPath: asset.asset_path,
        characterVersion: character.characterVersion, sha256: sha256(bytes), pose: 'base', bounds,
        width: image.width, height: image.height, ownerId: userId, characterId: character.id }
    } else if (['default', 'legacy', 'reviewed-default-pool'].includes(character.source)) {
      const entry = builtinEntry(character, user, seed, options)
      if (!entry) throw fail('找不到此角色已冻结版本的审核内置素材')
      ref = { source: 'reviewed-builtin', file: entry.file, characterVersion: entry.characterVersion,
        sha256: entry.sha256, sourceSha256: entry.sourceSha256, pose: entry.pose, bounds: entry.bounds,
        width: entry.width, height: entry.height, ownerId: userId, characterId: character.id }
    } else throw fail('角色尚无可找回的已审核素材')
    return { ...character, renderRef: ref }
  })
}

/** Materialize owner-scoped immutable copies; a changed hash fails before a paid call. */
export function prepareDailyCardCast(characters, userId, cardId, options) {
  return characters.map((character, index) => {
    const ref = character.renderRef
    if (!ref || ref.ownerId !== userId || ref.characterId !== character.id || ref.characterVersion !== character.characterVersion) throw fail('角色合成快照不匹配')
    const frozenPath = `${userId}/daily-cards/${cardId}/characters/${index}-${ref.sha256}.png`
    let bytes
    const frozenFull = path.resolve(options.mediaRoot, frozenPath)
    if (fs.lstatSync(frozenFull, { throwIfNoEntry: false }) || fs.lstatSync(path.dirname(frozenFull), { throwIfNoEntry: false })?.isSymbolicLink()) {
      bytes = readContainedFile(options.mediaRoot, frozenPath)
    } else {
      if (ref.source === 'reviewed-builtin') bytes = readContainedFile(options.characterAssetDir ?? DAILY_CARD_CHARACTER_ASSET_DIR, ref.file)
      else if (ref.source === 'approved-character-base' && ref.assetPath?.split('/')[0] === userId) bytes = readContainedFile(options.mediaRoot, ref.assetPath)
      else throw fail('审核角色引用无效')
    }
    if (sha256(bytes) !== ref.sha256) throw fail('已冻结的角色素材发生变化', 'DAILY_CARD_CHARACTER_HASH_MISMATCH')
    const decoded = transparentPng(bytes)
    if (JSON.stringify(decoded.bounds) !== JSON.stringify(ref.bounds) || decoded.image.width !== ref.width || decoded.image.height !== ref.height) throw fail('角色素材与审核快照不符')
    writeCardMedia(options.mediaRoot, frozenPath, bytes)
    return { character, ...decoded, frozenPath }
  })
}

function crop(image, bounds) {
  const [left, top, right, bottom] = bounds
  const result = new PNG({ width: right - left, height: bottom - top })
  for (let y = 0; y < result.height; y += 1) image.data.copy(result.data, y * result.width * 4,
    ((top + y) * image.width + left) * 4, ((top + y) * image.width + right) * 4)
  return result
}

function visibleCharacter(image) {
  // Reviewed PNGs contain near-transparent full-canvas residue. It must not
  // decide the scale or where a character's feet meet the foreground.
  let left = image.width; let top = image.height; let right = 0; let bottom = 0
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    if (image.data[(y * image.width + x) * 4 + 3] < 16) continue
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1)
  }
  if (right <= left || bottom <= top) throw fail('角色没有可辨识的完整可见轮廓')
  const bounds = [left, top, right, bottom]
  const source = crop(image, bounds)
  return { source, visibleSourceBounds: bounds }
}

function renderedContact(source, width, height) {
  // Sample the same bilinear alpha as drawRgba, so transparent padding or the
  // gap between two feet cannot be mistaken for a contact pixel.
  for (let y = height - 1; y >= 0; y -= 1) for (let distance = 0; distance < width; distance += 1) {
    const x = Math.floor(width / 2) + (distance % 2 ? -Math.ceil(distance / 2) : Math.floor(distance / 2))
    if (x < 0 || x >= width) continue
    const sx = (x + 0.5) * source.width / width - 0.5
    const sy = (y + 0.5) * source.height / height - 0.5
    let alpha = 0
    for (const [px, wx] of [[Math.floor(sx), 1 - (sx - Math.floor(sx))], [Math.ceil(sx), sx - Math.floor(sx)]]) {
      for (const [py, wy] of [[Math.floor(sy), 1 - (sy - Math.floor(sy))], [Math.ceil(sy), sy - Math.floor(sy)]]) {
        const offset = (Math.max(0, Math.min(source.height - 1, py)) * source.width + Math.max(0, Math.min(source.width - 1, px))) * 4
        alpha += source.data[offset + 3] * wx * wy
      }
    }
    if (alpha >= 64) return { x, y, alpha: Math.round(alpha) }
  }
  throw fail('角色缺少可辨识的接触轮廓', 'DAILY_CARD_GROUNDING_INVALID')
}

export function dailyCardGroundBand(quality, width = 1152, height = 2048) {
  // A model judgment is evidence, not invented geometry. Only the two fully
  // observed, full-width bands below are usable; missing/old QC fails closed.
  if (quality?.hasContinuousGround !== true || quality?.foregroundPerspectiveFit !== true
    || !['lower-third', 'lower-quarter'].includes(quality?.groundBand)) {
    throw fail('背景没有经过明确审核的全宽连续地面', 'DAILY_CARD_BACKGROUND_GROUND_UNSUITABLE')
  }
  return { left: Math.ceil(width * 0.04), top: Math.ceil(height * (quality.groundBand === 'lower-third' ? 0.67 : 0.76)),
    right: Math.floor(width * 0.96), bottom: Math.floor(height * 0.95), choice: quality.groundBand }
}

export function assertDailyCardGrounding(manifest, width = 1152, height = 2048) {
  const band = manifest?.grounding?.band
  if (manifest?.grounding?.version !== DAILY_CARD_GROUNDING_VERSION || !manifest.cast?.length
    || !band || band.left < 0 || band.right > width || band.top < 0 || band.bottom >= height) {
    throw fail('知识卡缺少已审核的连续地面带', 'DAILY_CARD_GROUNDING_INVALID')
  }
  for (const member of manifest.cast) {
    const [x, y] = member.groundContact ?? []
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < band.left || x >= band.right
      || y < band.top || y > band.bottom || member.renderedContactAlpha < 64
      || member.bounds[3] < y || member.bounds[1] >= y) {
      throw fail('角色接触轮廓不在已审核地面带内', 'DAILY_CARD_GROUNDING_INVALID')
    }
  }
}

function groundShadow(scene, left, baseline, width, cellHeight) {
  const radiusX = width * 0.36
  const radiusY = Math.min(13, cellHeight * 0.025)
  const centerX = left + width / 2
  for (let y = Math.max(0, Math.floor(baseline - radiusY)); y <= Math.min(scene.height - 1, Math.ceil(baseline + radiusY)); y += 1) {
    for (let x = Math.max(0, Math.floor(centerX - radiusX)); x <= Math.min(scene.width - 1, Math.ceil(centerX + radiusX)); x += 1) {
      const distance = ((x - centerX) / radiusX) ** 2 + ((y - baseline) / radiusY) ** 2
      if (distance >= 1) continue
      const alpha = 0.15 * (1 - distance) ** 2
      const offset = (y * scene.width + x) * 4
      for (let channel = 0; channel < 3; channel += 1) scene.data[offset + channel] = Math.round(scene.data[offset + channel] * (1 - alpha))
    }
  }
}

export function compositeDailyCard(background, cast, seed, { backgroundQuality } = {}) {
  if (!cast.length) throw fail('知识卡缺少出场角色')
  const scene = new PNG({ width: 1152, height: 2048 })
  const band = dailyCardGroundBand(backgroundQuality, scene.width, scene.height)
  drawRgba(scene, { width: background.width, height: background.height, data: background.pixels ?? background.data },
    { left: 0, top: 0, width: scene.width, height: scene.height, smooth: true })
  // Single ground plane. At most two rows; every frozen member is rendered or
  // the card fails explicitly when the cast cannot remain visibly complete.
  const rows = cast.length > 4 ? 2 : 1
  const columns = Math.ceil(cast.length / rows)
  const cellWidth = (band.right - band.left) / columns
  const cellHeight = rows === 1 ? scene.height * 0.38 : (band.bottom - band.top) * 0.78
  const baselines = rows === 1 ? [Math.round((band.top + band.bottom) / 2)] : [band.top, band.bottom]
  const manifest = []
  for (const [index, member] of cast.entries()) {
    const { source, visibleSourceBounds } = visibleCharacter(member.image)
    const row = Math.floor(index / columns)
    const rowCount = Math.min(columns, cast.length - row * columns)
    const column = index % columns
    const scale = Math.min(cellWidth * 0.86 / source.width, cellHeight / source.height)
    const width = Math.floor(source.width * scale); const height = Math.floor(source.height * scale)
    if (width < 64 || height < 96) throw fail('出场角色过多，无法保持全部角色清晰完整', 'DAILY_CARD_CAST_NOT_LEGIBLE')
    const left = Math.round((scene.width - rowCount * cellWidth) / 2 + column * cellWidth + (cellWidth - width) / 2)
    const contact = renderedContact(source, width, height)
    const baseline = baselines[row]
    const top = baseline - contact.y - 1
    if (left < 0 || top < 0 || left + width > scene.width || top + height > scene.height) throw fail('知识卡角色布局超出画布')
    const bounds = [left, top, left + width, top + height]
    if (manifest.some((other) => !(bounds[2] <= other.bounds[0] || other.bounds[2] <= bounds[0]
      || bounds[3] <= other.bounds[1] || other.bounds[3] <= bounds[1]))) {
      throw fail('出场角色无法在同一地面保持完整可见', 'DAILY_CARD_CAST_NOT_LEGIBLE')
    }
    groundShadow(scene, left, baseline, width, cellHeight)
    drawRgba(scene, source, { left, top, width, height, smooth: true })
    manifest.push({ characterId: member.character.id, characterVersion: member.character.characterVersion,
      sha256: member.character.renderRef.sha256, pose: member.character.renderRef.pose,
      sourcePath: member.frozenPath, bounds, visibleSourceBounds,
      groundContact: [left + contact.x, baseline], renderedContactAlpha: contact.alpha })
  }
  const renderManifest = { version: DAILY_CARD_COMPOSITOR_VERSION, seed, cast: manifest,
    grounding: { version: DAILY_CARD_GROUNDING_VERSION, alphaThreshold: 16, contactAlphaThreshold: 64,
      band, evidenceVersion: backgroundQuality.sceneQcVersion ?? null } }
  assertDailyCardGrounding(renderManifest, scene.width, scene.height)
  return { bytes: PNG.sync.write(scene), manifest: renderManifest }
}
