import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, putRecord } from './lib/db'

describe('首页主角文案', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('ken')
    await putRecord('scores', {
      id: 'current',
      title: '',
      sourceFileName: 'practice.png',
      scoreKey: 'avatar-copy-score',
      detectedTechniqueIds: [],
      verifiableTechniqueIds: [],
      draft: { title: '', tuning: 'standard', events: [] },
      createdAt: '2026-09-12T00:00:00.000Z',
    })
  })

  afterEach(() => cleanup())

  it('把主角作为用户化身，而不是第三方陪练', async () => {
    render(<App />)
    const hero = await screen.findByRole('region', { name: '今日练习' })

    expect(screen.getByText('今天，也来练一会儿琴吧')).toBeInTheDocument()
    expect(screen.getByText('按自己的节奏，把练习变成日常～')).toBeInTheDocument()
    expect(within(hero).getByText('一一女王的练习时间')).toBeInTheDocument()
    expect(screen.queryByText('今天，也弹一点喜欢')).not.toBeInTheDocument()
    expect(screen.queryByText('一一女王陪你练')).not.toBeInTheDocument()
  })
})
