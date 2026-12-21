/**
 * P1 媒体状态精确化(2026-09-15,规格 §一.3 / §5.1):
 * 「没有云端文件路径」≠「已超过 7 天被清理」。状态必须由数据判断:
 *
 * - available      :file_path 非空且文件确实在磁盘上;
 * - missing        :file_path 非空但磁盘文件不存在(异常丢失);
 * - expired        :留存清扫真实删除后显式落库(media_state='expired' + 清理时间/原因);
 * - upload-failed  :上传失败显式落库(预留,服务端无法替客户端断言时不用);
 * - not-uploaded   :显式标记从未上传(预留);
 * - unknown        :旧记录 file_path 为空且无任何媒体标记——不得补写虚构清理时间。
 *
 * 本地 Blob 是否存在是独立状态,由前端叠加判断(「云端已到期,本机仍可播放」)。
 */

import fs from 'node:fs'
import path from 'node:path'

export const MEDIA_STATES = ['not-uploaded', 'uploading', 'available', 'upload-failed', 'expired', 'missing', 'unknown']

/** 从 /media/<rel> 形式的 file_path 安全解析落盘绝对路径;非法路径返回 null。 */
export function resolveMediaFile(root, filePath) {
  if (typeof filePath !== 'string' || !filePath.startsWith('/media/')) return null
  const rel = decodeURIComponent(filePath.slice('/media/'.length))
  if (!rel || rel.includes('..') || rel.includes('\\') || rel.startsWith('/')) return null
  const full = path.resolve(root, rel)
  return full.startsWith(root + path.sep) ? full : null
}

/**
 * 计算单条视频记录的精确媒体状态。row 需含 file_path / media_state 字段。
 * 清理产生的终态(expired)以落库标记为准;file_path 非空时以磁盘实况为准(available/missing)。
 */
export function computeVideoMediaState(row, root) {
  if (row.media_state === 'expired') return 'expired'
  if (row.media_state === 'upload-failed') return 'upload-failed'
  if (row.media_state === 'not-uploaded') return 'not-uploaded'
  if (row.media_state === 'uploading') return 'uploading'
  if (row.file_path) {
    const full = resolveMediaFile(root, row.file_path)
    return full && fs.existsSync(full) ? 'available' : 'missing'
  }
  return 'unknown'
}
