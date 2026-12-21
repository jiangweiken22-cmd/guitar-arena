/** P5：吉他知识库数据校验（计划 §10.3 / §10.4 的入库门禁测试）。 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  GUITAR_KNOWLEDGE_TOPIC_BY_ID,
  GUITAR_KNOWLEDGE_CATEGORIES,
  GUITAR_KNOWLEDGE_TOPICS,
  activeTopics,
  topicsByCategory,
  topicsByDifficulty,
  validateTopics,
} from './guitar-knowledge-topics.mjs'

// 计划 §10.3 列出的 20 个示例主题，必须全部包含
const PLAN_EXAMPLE_IDS = [
  'why-six-strings',
  'standard-tuning-eadgbe',
  'thinnest-highest',
  'nut-and-saddle',
  'pick-thickness',
  'why-press-multiple-notes',
  'metronome-not-pusher',
  'open-string-meaning',
  'why-barre-hard',
  'good-pain-bad-pain',
  'acoustic-vs-electric-sound',
  'same-chord-many-shapes',
  'amp-changes-tone',
  'why-change-strings',
  'how-to-know-out-of-tune',
  'strum-direction',
  'slow-practice-gets-fast',
  'practice-in-measures',
  'remember-long-pieces',
  'guitar-role-in-band',
]

test('主题总数不少于 130', () => {
  assert.ok(GUITAR_KNOWLEDGE_TOPICS.length >= 130, `当前只有 ${GUITAR_KNOWLEDGE_TOPICS.length} 个`)
})

test('13 个分类定义与计划一致', () => {
  assert.equal(GUITAR_KNOWLEDGE_CATEGORIES.length, 13)
  assert.deepEqual([...GUITAR_KNOWLEDGE_CATEGORIES].sort(), [
    'chords', 'fingering', 'guitar-parts', 'maintenance', 'music-history',
    'myth-busting', 'pick', 'practice', 'rhythm', 'stage', 'strings', 'tone', 'tuning',
  ])
})

test('13 个分类全覆盖，且每类至少 8 个主题', () => {
  for (const category of GUITAR_KNOWLEDGE_CATEGORIES) {
    const topics = topicsByCategory(category)
    assert.ok(topics.length >= 8, `分类 ${category} 只有 ${topics.length} 个主题`)
  }
})

test('id 全局唯一且为 kebab-case', () => {
  const ids = GUITAR_KNOWLEDGE_TOPICS.map((topic) => topic.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) assert.match(id, /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, `非法 id: ${id}`)
})

test('validateTopics 通过内置全部主题', () => {
  const res = validateTopics()
  assert.equal(res.ok, true, res.errors.join('；'))
})

test('计划 §10.3 的 20 个示例主题全部存在', () => {
  for (const id of PLAN_EXAMPLE_IDS) {
    assert.ok(GUITAR_KNOWLEDGE_TOPIC_BY_ID[id], `缺少示例主题: ${id}`)
  }
})

test('本批主题全部 approved 且 active（入库要求）', () => {
  for (const topic of GUITAR_KNOWLEDGE_TOPICS) {
    assert.equal(topic.reviewStatus, 'approved', topic.id)
    assert.equal(topic.active, true, topic.id)
  }
  assert.equal(activeTopics().length, GUITAR_KNOWLEDGE_TOPICS.length)
})

test('每个主题至少 2 条 safeExamples', () => {
  for (const topic of GUITAR_KNOWLEDGE_TOPICS) {
    assert.ok(Array.isArray(topic.safeExamples) && topic.safeExamples.length >= 2, topic.id)
  }
})

test('泛用练习健康建议不假定有家长照顾，保留停练和求助提示', () => {
  for (const id of ['good-pain-bad-pain', 'callus-is-normal', 'myth-no-pain-no-gain']) {
    const topic = GUITAR_KNOWLEDGE_TOPIC_BY_ID[id]
    const advice = `${topic.verifiedFact}\n${topic.safeExamples.join('\n')}`
    assert.doesNotMatch(advice, /家长|小朋友|孩子/, id)
    assert.match(advice, /停.*休息/s, id)
    assert.match(advice, /必要时寻求专业帮助/, id)
  }
})

test('beginner 数量大于 intermediate（以入门为主）', () => {
  const beginner = topicsByDifficulty('beginner').length
  const intermediate = topicsByDifficulty('intermediate').length
  assert.ok(beginner > intermediate, `beginner=${beginner} intermediate=${intermediate}`)
  assert.equal(beginner + intermediate, GUITAR_KNOWLEDGE_TOPICS.length)
})

test('topicsByCategory / topicsByDifficulty 只返回匹配项，非法输入返回空', () => {
  for (const topic of topicsByCategory('tuning')) assert.equal(topic.category, 'tuning')
  for (const topic of topicsByDifficulty('beginner')) assert.equal(topic.difficulty, 'beginner')
  assert.deepEqual(topicsByCategory('nope'), [])
  assert.deepEqual(topicsByDifficulty('hard'), [])
})

test('activeTopics 只保留 approved 且 active 的主题', () => {
  const mixed = [
    { id: 'a', active: true, reviewStatus: 'approved' },
    { id: 'b', active: false, reviewStatus: 'approved' },
    { id: 'c', active: true, reviewStatus: 'draft' },
  ]
  assert.deepEqual(activeTopics(mixed).map((topic) => topic.id), ['a'])
})

function sampleTopic() {
  return {
    id: 'sample-topic',
    category: 'tuning',
    title: '示例主题',
    verifiedFact: '标准调弦从6弦到1弦依次是E、A、D、G、B、E。',
    childFriendlyExplanation: '六根空弦都有自己的名字，记住它们调弦就不慌。',
    safeExamples: ['依次拨六根空弦', '用调音器逐根弦对比'],
    difficulty: 'beginner',
    sourceNote: '通用吉他教材常识',
    reviewStatus: 'approved',
    active: true,
  }
}

test('validateTopics 能发现重复 id、缺字段、非法分类、超字数', () => {
  const dup = [sampleTopic(), { ...sampleTopic() }]
  const resDup = validateTopics(dup)
  assert.equal(resDup.ok, false)
  assert.ok(resDup.errors.some((e) => e.includes('id 重复')), resDup.errors.join('；'))

  const missing = [{ ...sampleTopic(), verifiedFact: undefined }]
  const resMissing = validateTopics(missing)
  assert.equal(resMissing.ok, false)
  assert.ok(resMissing.errors.some((e) => e.includes('verifiedFact')), resMissing.errors.join('；'))

  const badCategory = [{ ...sampleTopic(), id: 'bad-cat', category: 'rock' }]
  const resCat = validateTopics(badCategory)
  assert.equal(resCat.ok, false)
  assert.ok(resCat.errors.some((e) => e.includes('category')), resCat.errors.join('；'))

  const tooLong = [{ ...sampleTopic(), id: 'too-long', title: '字'.repeat(40) }]
  const resLong = validateTopics(tooLong)
  assert.equal(resLong.ok, false)
  assert.ok(resLong.errors.some((e) => e.includes('title')), resLong.errors.join('；'))

  const fewExamples = [{ ...sampleTopic(), id: 'few-ex', safeExamples: ['只有一条'] }]
  const resFew = validateTopics(fewExamples)
  assert.equal(resFew.ok, false)
  assert.ok(resFew.errors.some((e) => e.includes('safeExamples')), resFew.errors.join('；'))
})

test('validateTopics 拒绝空数组与非对象项', () => {
  assert.equal(validateTopics([]).ok, false)
  const res = validateTopics([null])
  assert.equal(res.ok, false)
})

test('researched rest topic names exact evidence and bilingual scope; remaining topics remain category-only', () => {
  const topic = GUITAR_KNOWLEDGE_TOPIC_BY_ID['rest-is-music']
  assert.match(topic.verifiedFact, /一个声部.*规定时值/)
  assert.match(topic.verifiedFact, /稳定节拍.*继续数拍/)
  assert.doesNotMatch(topic.childFriendlyExplanation, /更厉害/)
  assert.equal(topic.sourceReferences.length, 2)
  assert.deepEqual(topic.sourceReferences.map((ref) => ref.url), [
    'https://www.musictheory.net/lessons/13', 'https://www.classicalguitarcorner.com/rests-in-music/',
  ])
  assert.match(topic.translations.en.verifiedFact, /musical part.*steady-beat practice/)
  assert.match(topic.translations.en.practiceTip, /four silent beats/)
  for (const other of GUITAR_KNOWLEDGE_TOPICS.filter((item) => item.id !== topic.id)) {
    assert.equal(other.sourceReferences, undefined, other.id)
  }
})

test('structured source gate rejects unsafe URLs, incomplete bilingual evidence and impossible dates', () => {
  const topic = GUITAR_KNOWLEDGE_TOPIC_BY_ID['rest-is-music']
  for (const [field, value] of [
    ['url', 'javascript:alert(1)'], ['url', 'http://example.com'], ['url', 'https://user:pass@example.com/'],
    ['url', 'https://example.com/unsafe path'], ['url', 'https://example.com\\bad'],
    ['title', { en: 'Rests' }], ['publisher', { 'zh-CN': '音乐站', en: '' }], ['verifiedAt', '2026-02-30'],
    ['captureSha256', 'unknown'], ['evidenceId', ''],
  ]) {
    const copy = structuredClone(topic)
    copy.sourceReferences[0][field] = value
    const result = validateTopics([copy])
    assert.equal(result.ok, false, `${field}: ${value}`)
    assert.ok(result.errors.some((error) => error.includes('sourceReferences')))
  }
  const missingEnglish = structuredClone(topic)
  delete missingEnglish.translations.en.practiceTip
  assert.equal(validateTopics([missingEnglish]).ok, false)
  const duplicate = structuredClone(topic)
  duplicate.sourceReferences.push(duplicate.sourceReferences[0])
  assert.equal(validateTopics([duplicate]).ok, false)
})
