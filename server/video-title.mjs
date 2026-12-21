/**
 * 服务端视频标题清洗口径(2026-10-19,与 src/domain/videoTitle.ts 同规则):
 * 教师端「近期动态」等场景在服务端拼接句子,前端拿不到原始标题做清洗,
 * 因此把同一套机器名判定移植到这里。规则改动时两边同步。
 *
 * 1) 去掉常见音视频扩展名;
 * 2) 机器名形态(UUID 段/相机名/纯时间戳)返回空串,由调用方回退「练习视频」;
 * 3) 其余保留用户原名。
 */

const VIDEO_EXT = /\.(mp4|mov|webm|m4v|avi|mkv|mpg|mpeg|mp3|wav|m4a|aac|flac)$/i

/** f_f56a6071-969f-4baf-… / 550e8400-e29b-41d4-… 等 UUID 段机器名 */
const MACHINE_NAME = /^(?:f_)?[0-9a-f]{8}(?:-[0-9a-f]{4,}){2,}[0-9a-f]*$/i
const CAMERA_NAME = /^(?:img|vid|pxl|dsc|mmy|mv|photo)[-_ ]?\d{3,}$/i
const PURE_STAMP = /^\d{6,8}[-_]?\d{4,6}$/

export function displayVideoTitle(raw) {
  const stem = String(raw ?? '').trim().replace(VIDEO_EXT, '').trim()
  if (!stem) return ''
  if (MACHINE_NAME.test(stem) || CAMERA_NAME.test(stem) || PURE_STAMP.test(stem)) return ''
  return stem
}

/** 动态句子拼接:可读标题带《》,机器名回退为不带书名号的一句(避免「练习视频《练习视频》」重复)。 */
export function videoSubjectVerb(raw, verb) {
  const clean = displayVideoTitle(raw)
  return clean ? `${verb}《${clean}》` : verb
}
