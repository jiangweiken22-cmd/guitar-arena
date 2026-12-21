/**
 * 技能参考视频库管理(示范视频服务端化)。
 * 上传默认走服务端(POST /teacher/reference-videos/upload:魔数/大小校验后落盘服务端
 * 媒体目录 reference-videos/<teacherId>/,所有与上传教师有生效师生关系的学员可播放);
 * 服务端不可用(断网/5xx)时降级保存到本机 IndexedDB,并如实标注「本机」。
 * 内容类失败(400/413/415)不降级,如实报错,不假装成功。
 * 旧版本机库条目不丢,同样标注「本机」;服务端条目暂无删除端点,界面不提供删除。
 */

import { useEffect, useState } from 'react'
import { useTeacherText, teacherNotice, type TeacherNoticeHandler } from './shared'
import { loadSkillVideoLibrary, MAX_SKILL_VIDEO_BYTES, saveSkillVideoLibrary, type SkillVideoItem } from '../../lib/skillVideos'
import { TECHNIQUES, type TechniqueId } from '../../domain/skills'
import { OURS_TO_NODE } from '../../domain/skillChart'
import { ApiError } from '../../lib/api/client'
import { fetchReferenceVideos, uploadReferenceVideo, type ReferenceVideoRow, type ReferenceVideoUploadResult } from '../../lib/api/teacher'
import { blobToBase64 } from '../scores/media'
import { k3VideoMimeType } from '../../lib/k3/cloudReview'

/** 服务端技能(techniqueId) → 展示名:技能树节点名优先,其次教材技能名。 */
const SKILL_OPTIONS = TECHNIQUES.map((technique) => ({ id: technique.id, label: OURS_TO_NODE[technique.id] ?? technique.name }))

function skillLabel(techniqueId: string): string {
  return SKILL_OPTIONS.find((option) => option.id === techniqueId)?.label ?? techniqueId
}

/** 文件 → 服务端示范视频(base64 转换 + 上传);抛错原样上抛,由调用方决定降级或如实报错。 */
export async function uploadReferenceVideoToServer(input: { techniqueId: TechniqueId; file: File }): Promise<ReferenceVideoUploadResult> {
  const base64 = await blobToBase64(input.file)
  return uploadReferenceVideo({
    techniqueId: input.techniqueId,
    title: input.file.name,
    fileName: input.file.name,
    mimeType: k3VideoMimeType(input.file),
    base64,
  })
}

export function SkillVideoAdmin({ onNotice }: { onNotice: TeacherNoticeHandler }) {
  const s = useTeacherText()
  const [library, setLibrary] = useState<SkillVideoItem[]>([])
  const [serverVideos, setServerVideos] = useState<ReferenceVideoRow[]>([])
  const [serverAvailable, setServerAvailable] = useState(true)
  const [skill, setSkill] = useState('')
  const [uploading, setUploading] = useState(false)
  useEffect(() => {
    void loadSkillVideoLibrary().then(setLibrary)
    void fetchReferenceVideos()
      .then((rows) => { setServerVideos(rows); setServerAvailable(true) })
      .catch(() => { setServerVideos([]); setServerAvailable(false) })
  }, [])
  const upload = async (file: File | undefined) => {
    if (!file || !skill) { onNotice('先选择技能再上传视频。'); return }
    if (file.size > MAX_SKILL_VIDEO_BYTES) { onNotice('参考视频请控制在 100MB 以内。'); return }
    setUploading(true)
    try {
      await uploadReferenceVideoToServer({ techniqueId: skill as TechniqueId, file })
      const rows = await fetchReferenceVideos()
      setServerVideos(rows)
      setServerAvailable(true)
      onNotice(...teacherNotice('「{{name}}」的示范视频已上传到服务端，所有绑定学员可见。', { name: skillLabel(skill) }, ['name']))
    } catch (error) {
      if (error instanceof ApiError && (error.status === 400 || error.status === 413 || error.status === 415)) {
        /* 内容类失败(类型/大小/技能)如实报错,不降级到本机假装成功 */
        onNotice(...teacherNotice('上传失败：{{error}}', { error: error.message }))
      } else {
        /* 断网/服务端不可用 → 本机降级,如实标注 */
        try {
          const label = skillLabel(skill)
          const rest = library.filter((item) => item.skill !== label)
          const next = [...rest, { id: `sv-${Date.now()}`, skill: label, fileName: file.name, uploadedAt: new Date().toISOString(), video: file }]
          await saveSkillVideoLibrary(next)
          setLibrary(next)
          setServerAvailable(false)
          onNotice(...teacherNotice('服务端暂不可用，「{{name}}」的示范视频已保存到本机（仅这台设备可见）。', { name: label }, ['name']))
        } catch { onNotice('上传失败，请稍后再试。') }
      }
    }
    setUploading(false)
  }
  const remove = async (skillName: string) => {
    try {
      const next = library.filter((item) => item.skill !== skillName)
      await saveSkillVideoLibrary(next)
      setLibrary(next)
      onNotice(...teacherNotice('已移除本机上「{{name}}」的参考视频。', { name: skillName }, ['name']))
    } catch {
      onNotice('参考视频移除失败，请稍后再试。')
    }
  }
  return <div className="skill-video-admin">
    <span className="teacher-video-commentbox">
      <select aria-label={s("选择技能")} value={skill} onChange={(event) => setSkill(event.target.value)}>
        <option value="">{s("选择技能…")}</option>
        {SKILL_OPTIONS.map((option) => <option key={option.id} value={option.id}>{s(option.label)}</option>)}
      </select>
      <label className="teacher-ref-upload">{s("上传/替换视频")}<input type="file" accept="video/mp4,video/quicktime,video/webm" disabled={uploading || !skill} onChange={(event) => { void upload(event.target.files?.[0]); event.target.value = '' }} /></label>
    </span>
    {!serverAvailable && <p className="onboarding-hint">{s("服务端暂不可用：新上传会先保存在这台设备上（标注「本机」），学员端暂时看不到；服务端恢复后可重新上传。")}</p>}
    {serverVideos.length + library.length > 0 ? <ul className="tb-list">
      {serverVideos.map((row) => <li key={row.id} className="tb-item">
        <div><b>{s(skillLabel(row.techniqueId))}</b><p>{row.title}</p><small>{row.createdAt.slice(0, 10)}  {s("· 服务端 · 所有绑定学员可见")}</small></div>
      </li>)}
      {library.map((item) => <li key={item.id} className="tb-item">
        <div><b>{s(item.skill)}</b><p>{item.fileName}</p><small>{item.uploadedAt.slice(0, 10)}  {s("· 本机（仅这台设备可见）")}</small></div>
        <button type="button" className="quiet danger" onClick={() => void remove(item.skill)}>{s("移除")}</button>
      </li>)}
    </ul> : <p className="onboarding-hint">{s("还没有技能参考视频。选技能、传视频，默认上传到服务端（所有绑定学员可见）；服务端不可用时会先保存在这台设备上并标注「本机」。")}</p>}
  </div>
}
