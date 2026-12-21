import { putRecord } from '../lib/db'

/**
 * 测试助手：为当前会话账号写入一条最小可用的「当前曲谱」，
 * 让学员直接落在主界面，而不经过首谱引导页。
 *
 * 产品行为（所有账号统一，无 ken 特判）：没有曲谱的学员账号会先看到
 * 首谱引导页；需要直接进入首页/练习页的测试用这个助手显式准备数据。
 */
export async function seedCurrentScoreForTest(overrides: Record<string, unknown> = {}): Promise<void> {
  await putRecord('scores', {
    id: 'current',
    title: '测试练习曲',
    sourceFileName: 'test-score.png',
    createdAt: '2026-09-01T00:00:00.000Z',
    scoreKey: 'test-score-key',
    detectedTechniqueIds: ['single-note'],
    verifiableTechniqueIds: [],
    reviewHistory: [],
    confirmedFingerings: {},
    draft: {
      schemaVersion: 2,
      title: '测试练习曲',
      tuning: 'standard',
      notation: 'tab',
      provenance: { providerId: 'test', inputHash: 'sha256:test' },
      warnings: [],
      events: [],
    },
    ...overrides,
  })
}

/**
 * 测试助手：写入一条带「内置结构化示例谱」身份的当前曲谱（Beethoven · 欢乐颂）。
 * 练习页会据此用真实组件渲染六线谱，不依赖发布包中的媒体夹具。
 */
export async function seedExampleScoreForTest(): Promise<void> {
  await seedCurrentScoreForTest({
    title: 'Beethoven · 欢乐颂',
    sourceFileName: 'builtin-structured-score',
    scoreKey: 'seeded-example-score-key',
    draft: {
      schemaVersion: 2,
      title: 'Beethoven · 欢乐颂',
      tuning: 'standard',
      notation: 'tab',
      provenance: { providerId: 'seeded-example', inputHash: 'sha256:seeded-example' },
      warnings: [],
      events: [],
    },
  })
}
