/**
 * 技能参考视频共享库(本机 IndexedDB,记录 id 以 u: 开头跳过命名空间前缀,天然全账号共享)。
 * 老师上传/替换/移除;学员技能详情弹窗读同一份记录。
 * 从 App.tsx 抽出:老师后台(components/teacher)与学员技能树共用。
 */

import { getRecordAny, putRecord } from './db'

export type SkillVideoItem = { id: string; skill: string; fileName: string; uploadedAt: string; video: Blob }

const SKILL_VIDEOS_RECORD = 'u:shared:skill-videos'

/** 本机视频入库上限(与 VideoReview 存档口径一致,100MB)。 */
export const MAX_SKILL_VIDEO_BYTES = 100 * 1024 * 1024

export async function loadSkillVideoLibrary(): Promise<SkillVideoItem[]> {
  try {
    return (await getRecordAny<{ id: string; items: SkillVideoItem[] }>('settings', SKILL_VIDEOS_RECORD))?.items ?? []
  } catch {
    return []
  }
}

export async function saveSkillVideoLibrary(items: SkillVideoItem[]): Promise<void> {
  await putRecord('settings', { id: SKILL_VIDEOS_RECORD, items })
}
