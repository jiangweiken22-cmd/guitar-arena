/**
 * 视频标题展示口径(2026-10-19 教师端实截驱动):
 * 上传默认把原始文件名当标题,UUID/相机名(如 f_f56a6071-969f-….mp4、IMG_6012.mov)
 * 直接展示不可读、且在窄列里折行顶到操作钮。这里统一:
 * 1) 去掉常见音视频扩展名;
 * 2) 机器名形态(UUID 段/纯数字相机名/f_ 前缀哈希)返回空串,由调用方回退「练习视频」;
 * 3) 其余保留用户原名(如「真实视频线上验收样本」「practice-demo」)。
 */

const VIDEO_EXT = /\.(mp4|mov|webm|m4v|avi|mkv|mpg|mpeg|mp3|wav|m4a|aac|flac)$/i

/** f_f56a6071-969f-4baf-… / 550e8400-e29b-41d4-… / IMG_6012 / 20260914_213000 等机器名 */
const MACHINE_NAME = /^(?:f_)?[0-9a-f]{8}(?:-[0-9a-f]{4,}){2,}[0-9a-f]*$/i
const CAMERA_NAME = /^(?:img|vid|pxl|dsc|mmy|mv|photo)[-_ ]?\d{3,}$/i
const PURE_STAMP = /^\d{6,8}[-_]?\d{4,6}$/

export function displayVideoTitle(raw: string | null | undefined): string {
  const stem = (raw ?? '').trim().replace(VIDEO_EXT, '').trim()
  if (!stem) return ''
  if (MACHINE_NAME.test(stem) || CAMERA_NAME.test(stem) || PURE_STAMP.test(stem)) return ''
  return stem
}
