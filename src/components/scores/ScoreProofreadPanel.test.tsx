/**
 * P3 识谱校对器测试:历史栈(撤销/重做 ≥20 步)、unknown 原样保留、
 * needsReview 徽标、确认保存的解析与回调。
 */

import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  PROOFREAD_HISTORY_LIMIT,
  ScoreProofreadPanel,
  createProofreadHistory,
  parseProofreadConfirm,
  pushProofreadEdit,
  redoProofread,
  summarizeDraftField,
  undoProofread,
  type ProofreadEdits,
} from './ScoreProofreadPanel'
import type { RecognizedScoreDraft } from '../../lib/api/scores'

const baseDraft: RecognizedScoreDraft = {
  status: 'draft',
  source: 'kimi',
  recognizedAt: '2026-10-01T08:00:00.000Z',
  needsReview: ['chords'],
  titleGuess: '小星星',
  measures: 8,
  beats: 4,
  chords: ['C', 'G'],
  tabEvents: [{ bar: 1, beat: 1, string: 5, fret: 3 }],
  jianpu: '1 1 5 5',
  techniqueCandidates: ['single-note'],
  confidence: 0.72,
  unknownFields: [],
}

const edits = (partial: Partial<ProofreadEdits> = {}): ProofreadEdits => ({ title: '小星星', chordsText: 'C、G', beatsText: '4', ...partial })

describe('校对历史栈(纯函数)', () => {
  it('push/undo/redo:新编辑清空 future,相同值不产生历史', () => {
    let history = createProofreadHistory(edits())
    expect(pushProofreadEdit(history, edits())).toBe(history) // 相同值不入栈
    history = pushProofreadEdit(history, edits({ title: '变奏曲' }))
    history = pushProofreadEdit(history, edits({ title: '变奏曲', chordsText: 'C' }))
    expect(history.present.chordsText).toBe('C')
    history = undoProofread(history)
    expect(history.present.title).toBe('变奏曲')
    expect(history.present.chordsText).toBe('C、G')
    history = redoProofread(history)
    expect(history.present.chordsText).toBe('C')
    history = undoProofread(history)
    history = pushProofreadEdit(history, edits({ title: '另一首' }))
    expect(history.future).toHaveLength(0) // 新分支后不可重做
  })

  it(`历史栈至少保留 20 步(上限 ${PROOFREAD_HISTORY_LIMIT})`, () => {
    let history = createProofreadHistory(edits())
    for (let index = 1; index <= 30; index += 1) history = pushProofreadEdit(history, edits({ title: `第 ${index} 版` }))
    expect(history.past.length).toBe(30)
    for (let index = 0; index < 20; index += 1) history = undoProofread(history)
    expect(history.present.title).toBe('第 10 版')
  })
})

describe('确认保存解析', () => {
  it('chords 用顿号/逗号拆分;beats 解析为正整数;标题去空白', () => {
    const result = parseProofreadConfirm(baseDraft, edits({ title: '  我的小星星  ', chordsText: 'C, G、Am F', beatsText: '3' }))
    expect(result).toEqual({ title: '我的小星星', chords: ['C', 'G', 'Am', 'F'], beats: 3 })
  })

  it('unknown 字段原样保留,不做猜测填充', () => {
    const unknownDraft: RecognizedScoreDraft = { ...baseDraft, chords: 'unknown', beats: 'unknown', unknownFields: ['chords', 'beats'] }
    const result = parseProofreadConfirm(unknownDraft, edits({ chordsText: 'unknown', beatsText: 'unknown' }))
    expect(result.chords).toBe('unknown')
    expect(result.beats).toBe('unknown')
  })

  it('summarizeDraftField:null→—,unknown→unknown,数组→条数', () => {
    expect(summarizeDraftField(null)).toBe('—')
    expect(summarizeDraftField('unknown')).toBe('unknown')
    expect(summarizeDraftField([1, 2, 3])).toBe('共 3 条')
    expect(summarizeDraftField('1 5 3')).toBe('1 5 3')
  })
})

describe('识谱校对器 UI', () => {
  afterEach(() => cleanup())

  it('needsReview 字段标「需要确认」;可编辑标题/和弦/拍数;撤销/重做可用', async () => {
    const onConfirm = vi.fn()
    const user = userEvent.setup()
    render(<ScoreProofreadPanel draft={baseDraft} onConfirm={onConfirm} />)

    expect(screen.getByText('需要确认')).toBeInTheDocument()
    expect(screen.getByLabelText('曲目标题')).toHaveValue('小星星')
    expect(screen.getByLabelText('和弦进行')).toHaveValue('C、G')
    expect(screen.getByLabelText('每小节拍数')).toHaveValue('4')
    // 只读字段展示
    expect(screen.getByText('8')).toBeInTheDocument() // 小节数
    expect(screen.getByText('72%')).toBeInTheDocument() // 识别把握

    await user.clear(screen.getByLabelText('和弦进行'))
    await user.type(screen.getByLabelText('和弦进行'), 'C、Am')
    expect(screen.getByLabelText('和弦进行')).toHaveValue('C、Am')
    await user.click(screen.getByRole('button', { name: '撤销' }))
    // 逐键入栈,撤销一步回到上一个字符态;连续撤销回到最初
    await user.click(screen.getByRole('button', { name: '撤销' }))
    await user.click(screen.getByRole('button', { name: '重做' }))
    expect(screen.getByRole('button', { name: '重做' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: '确认保存' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm.mock.calls[0][0].title).toBe('小星星')
  })

  it('采纳识别标题按钮把 titleGuess 填回标题框', async () => {
    const user = userEvent.setup()
    render(<ScoreProofreadPanel draft={baseDraft} onConfirm={() => undefined} />)
    const titleInput = screen.getByLabelText('曲目标题')
    await user.clear(titleInput)
    await user.type(titleInput, '我自己起的名字')
    await user.click(screen.getByRole('button', { name: '采纳「小星星」' }))
    expect(titleInput).toHaveValue('小星星')
  })

  it('unknown 字段显示「待确认」徽标且输入框原样为 unknown(不静默猜测)', () => {
    const unknownDraft: RecognizedScoreDraft = { ...baseDraft, chords: 'unknown', unknownFields: ['chords'] }
    render(<ScoreProofreadPanel draft={unknownDraft} onConfirm={() => undefined} />)
    expect(screen.getByText('待确认')).toBeInTheDocument()
    expect(screen.getByLabelText('和弦进行')).toHaveValue('unknown')
  })
})
