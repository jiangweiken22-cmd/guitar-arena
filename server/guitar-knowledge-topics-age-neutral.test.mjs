import assert from 'node:assert/strict'
import test from 'node:test'
import { GUITAR_KNOWLEDGE_TOPIC_BY_ID } from './guitar-knowledge-topics.mjs'

test('学习知识主题不把学习者默认称为儿童', () => {
  for (const topic of Object.values(GUITAR_KNOWLEDGE_TOPIC_BY_ID)) {
    assert.doesNotMatch(`${topic.verifiedFact}\n${topic.childFriendlyExplanation}`, /小朋友|孩子|大人/)
    assert.doesNotMatch((topic.safeExamples ?? []).join('\n'), /小朋友|孩子|大人/)
  }
})
