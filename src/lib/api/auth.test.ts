/** patchLearnerProfile 单测:写回服务端 + 更新内存态会话(fetchImpl 注入,不依赖全局 mock)。 */

import assert from 'node:assert/strict'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { patchLearnerProfile, setSessionUser } from './auth'

function okFetch(profile: unknown) {
  return vi.fn(async () => new Response(JSON.stringify({ learnerProfile: profile }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })) as unknown as typeof fetch
}

describe('patchLearnerProfile', () => {
  beforeEach(() => {
    setSessionUser(null)
  })

  it('PATCH /me/learner-profile 并回写内存态会话', async () => {
    setSessionUser({
      id: 'u1', username: 'test', displayName: '测试', roles: ['learner'],
      learnerProfile: { dailyGoalMinutes: 20, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: null },
    })
    const serverProfile = { dailyGoalMinutes: 30, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-13T12:00:00.000Z' }
    const fetchImpl = okFetch(serverProfile)
    const result = await patchLearnerProfile({ dailyGoalMinutes: 30, completeOnboarding: true }, { fetchImpl })
    expect(result).toEqual(serverProfile)
    const call = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]
    assert.equal((call[1] as RequestInit).method, 'PATCH')
    assert.match(String(call[0]), /\/api\/v1\/me\/learner-profile$/)
    assert.deepEqual(JSON.parse(String((call[1] as RequestInit).body)), { dailyGoalMinutes: 30, completeOnboarding: true })
  })

  it('将每周练习目标与每日目标一起提交，并以服务端回读值为准', async () => {
    setSessionUser({
      id: 'u1', username: 'test', displayName: '测试', roles: ['learner'],
      learnerProfile: { dailyGoalMinutes: 20, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: null },
    })
    const serverProfile = { dailyGoalMinutes: 10, weeklySessions: 7, timezone: 'Asia/Shanghai', onboardingCompletedAt: null }
    const fetchImpl = okFetch(serverProfile)
    const result = await patchLearnerProfile({ dailyGoalMinutes: 10, weeklySessions: 7 }, { fetchImpl })
    expect(result).toEqual(serverProfile)
    const call = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]
    assert.deepEqual(JSON.parse(String((call[1] as RequestInit).body)), { dailyGoalMinutes: 10, weeklySessions: 7 })
  })

  it('无会话时不回写内存态但仍返回服务端档案', async () => {
    const serverProfile = { dailyGoalMinutes: 10, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: null }
    const result = await patchLearnerProfile({ dailyGoalMinutes: 10, weeklySessions: 5 }, { fetchImpl: okFetch(serverProfile) })
    expect(result.dailyGoalMinutes).toBe(10)
    expect(result.weeklySessions).toBe(5)
  })
})
