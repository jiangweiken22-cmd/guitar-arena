import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('学员文案保持年龄中性', () => {
  it('用户可见的主要入口与导出文案不默认学员是儿童', () => {
    const sources = [
      read('./views/LoginPage.tsx'),
      read('./components/teacher/TeacherDashboard.tsx'),
      read('./views/Onboarding.tsx'),
      read('./views/SettingsPage.tsx'),
      read('./components/poster/bundleCompose.ts'),
      read('./lib/poster/compose.ts'),
    ].join('\n')

    for (const phrase of [
      ['用音乐点亮更多', '孩子'].join(''),
      ['用音乐点亮每个', '孩子的成长'].join(''),
      ['让更多', '孩子受益'].join(''),
      ['孩子', '姓名'].join(''),
      ['小', '琴童'].join(''),
      ['儿童', '吉他陪练'].join(''),
    ]) {
      expect(sources).not.toContain(phrase)
    }
    expect(sources).toContain('姓名或昵称')
    expect(sources).toContain('练吉他学员')
    expect(sources).toContain('吉他陪练')

  })
})
