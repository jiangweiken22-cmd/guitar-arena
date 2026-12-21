import type { DailyKnowledgeSourceReference } from '../lib/api/dailyKnowledgeCards'

export const dailyKnowledgeSourceFixture: DailyKnowledgeSourceReference = {
  id: 'music-theory-rests', url: 'https://www.musictheory.net/lessons/13',
  title: { 'zh-CN': '休止符时值', en: 'Rest Duration' },
  publisher: { 'zh-CN': 'musictheory.net', en: 'musictheory.net' },
  verifiedAt: '2026-10-16', evidenceId: 'rest-is-music/musictheory-net/2026-10-16', captureSha256: 'd'.repeat(64),
}
