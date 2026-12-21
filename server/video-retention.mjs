/**
 * 练习视频 7 天留存(2026-09-14 用户要求;2026-09-15 P1 媒体状态精确化):
 * 视频文件只存一周,防止占满服务器磁盘;
 * 评语文本(ai_comment/ai_review_json/teacher_comment)永久保留——历史评语随时可看。
 *
 * 两层清扫:
 * 1) DB 驱动:video_reviews.file_path 非空且 created_at 超过 7 天 → 删文件 +
 *    file_path=NULL + media_state='expired'(带清理时间与原因,前端据此精确显示);
 *    删除失败(权限等)不伪装成功:保留 file_path、记录 media_clean_error,下轮重试。
 * 2) 孤儿文件:<MEDIA_DIR>/<userId>/videos/ 下按 mtime 超 7 天且 DB 无引用的文件直接删
 *    (上传成功但提交记录失败/旧版遗留的缝隙)。
 * 老师的 reference_videos 不在清扫范围(教学资产,非用户练习视频)。
 */

import fs from 'node:fs'
import path from 'node:path'
import { getEffectiveValue } from './config-center.mjs'
import { resolveMediaDir } from './generation.mjs'
import { resolveMediaFile } from './media-state.mjs'

export const VIDEO_RETENTION_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * 执行一轮清扫。nowMs 可注入(测试用);返回 { rowsCleared, orphansRemoved, cleanErrors, bytes, dryRun }。
 * 单个文件删除失败不拖垮整轮——记录 media_clean_error 落库,下轮再试。
 * P3:保留期缺省读配置中心(media.retentionDays);缩短只影响之后到期的判定,保存配置时不立即批量删除。
 * P5c:dryRun=true 只盘点不删除/不落库(管理后台「清理预览」);bytes 为(将)释放的文件字节数。
 */
export function sweepExpiredVideos(db, { nowMs = Date.now(), retentionDays, dryRun = false } = {}) {
  const days = retentionDays ?? getEffectiveValue(db, 'media.retentionDays')
  const root = resolveMediaDir()
  const cutoffIso = new Date(nowMs - days * DAY_MS).toISOString()
  const cutoffMs = nowMs - days * DAY_MS
  let rowsCleared = 0
  let orphansRemoved = 0
  let cleanErrors = 0
  let bytes = 0
  /* dry-run 去重:同一路径可能被 video_reviews 与 media_files 各引用一次,预览字节只计一遍 */
  const countedPaths = new Set()
  const fileSize = (full) => {
    if (!full || !fs.existsSync(full)) return 0
    const size = fs.statSync(full).size
    if (dryRun) {
      if (countedPaths.has(full)) return 0
      countedPaths.add(full)
    }
    return size
  }

  /* 1) DB 驱动:过期记录删文件 + 精确终态落库(评语保留) */
  const expired = db.prepare(
    'SELECT id, file_path FROM video_reviews WHERE file_path IS NOT NULL AND created_at < ?',
  ).all(cutoffIso)
  const nowIso = new Date(nowMs).toISOString()
  for (const row of expired) {
    const full = resolveMediaFile(root, row.file_path)
    const size = fileSize(full)
    if (dryRun) {
      bytes += size
      rowsCleared += 1
      continue
    }
    if (full && fs.existsSync(full)) {
      try {
        fs.unlinkSync(full)
        bytes += size
      } catch (error) {
        /* 删除失败(权限等):不伪装清理成功——保留 file_path 与可重试状态 */
        db.prepare('UPDATE video_reviews SET media_clean_error = ?, updated_at = ? WHERE id = ?')
          .run(String(error?.code ?? error?.message ?? 'unlink-failed'), nowIso, row.id)
        cleanErrors += 1
        continue
      }
    }
    db.prepare(`UPDATE video_reviews
      SET file_path = NULL, media_state = 'expired', media_cleaned_at = ?, media_clean_reason = 'retention-7d',
        media_clean_error = NULL, updated_at = ?
      WHERE id = ?`).run(nowIso, nowIso, row.id)
    rowsCleared += 1
  }

  /* 2) media_files 驱动(P4 规格 §5.4):到期媒体统一清理;排队/运行中的点评任务持有短期引用,跳过 */
  const activeMediaIds = new Set(
    db.prepare(`SELECT v.media_id AS id FROM videos v
      JOIN video_review_jobs j ON j.video_id = v.id
      WHERE j.status IN ('queued', 'running') AND v.media_id IS NOT NULL`).all()
      .map((row) => row.id),
  )
  const dueMedia = db.prepare("SELECT * FROM media_files WHERE state = 'available' AND expires_at IS NOT NULL AND expires_at < ?").all(nowIso)
  for (const media of dueMedia) {
    if (activeMediaIds.has(media.id)) continue
    const full = resolveMediaFile(root, media.path)
    const size = fileSize(full)
    if (dryRun) {
      bytes += size
      rowsCleared += 1
      continue
    }
    if (full && fs.existsSync(full)) {
      try {
        fs.unlinkSync(full)
        bytes += size
      } catch (error) {
        /* 删除失败不伪装成功:记录错误,下轮重试 */
        db.prepare('UPDATE media_files SET clean_error = ? WHERE id = ?')
          .run(String(error?.code ?? error?.message ?? 'unlink-failed'), media.id)
        cleanErrors += 1
        continue
      }
    }
    db.prepare("UPDATE media_files SET state = 'expired', cleaned_at = ?, clean_reason = 'retention-7d', clean_error = NULL WHERE id = ?")
      .run(nowIso, media.id)
    /* 引用同一路径的点评记录同步终态(同一媒体被多条旧记录引用时统一计算,不由最旧一条误删) */
    db.prepare(`UPDATE video_reviews
      SET file_path = NULL, media_state = 'expired', media_cleaned_at = ?, media_clean_reason = 'retention-7d',
        media_clean_error = NULL, updated_at = ?
      WHERE file_path = ?`).run(nowIso, nowIso, media.path)
    rowsCleared += 1
  }

  /* 3) 孤儿文件:videos/ 目录下 mtime 超期且 DB 无引用的文件 */
  const referenced = new Set(
    db.prepare('SELECT file_path FROM video_reviews WHERE file_path IS NOT NULL').all()
      .map((row) => row.file_path),
  )
  for (const row of db.prepare("SELECT path FROM media_files WHERE state = 'available'").all()) referenced.add(row.path)
  let userDirs = []
  try { userDirs = fs.readdirSync(root, { withFileTypes: true }) } catch { return { rowsCleared, orphansRemoved, cleanErrors, bytes, dryRun } }
  for (const entry of userDirs) {
    if (!entry.isDirectory()) continue
    const videosDir = path.join(root, entry.name, 'videos')
    let files = []
    try { files = fs.readdirSync(videosDir, { withFileTypes: true }) } catch { continue }
    for (const file of files) {
      if (!file.isFile()) continue
      const full = path.join(videosDir, file.name)
      const mediaPath = `/media/${entry.name}/videos/${file.name}`
      if (referenced.has(mediaPath)) continue
      try {
        const stat = fs.statSync(full)
        if (stat.mtimeMs < cutoffMs) {
          if (dryRun) {
            bytes += stat.size
            orphansRemoved += 1
            continue
          }
          fs.unlinkSync(full)
          bytes += stat.size
          orphansRemoved += 1
        }
      } catch { /* 单个文件失败下轮再试 */ }
    }
  }
  return { rowsCleared, orphansRemoved, cleanErrors, bytes, dryRun }
}
