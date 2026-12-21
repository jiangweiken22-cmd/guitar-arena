/**
 * 宝箱 v2 状态机 hook(计划 §9):
 * - 视图永远以服务端为准:进入/重开刷新一次,重复点击、刷新、断网恢复都不重复发奖;
 * - opening 摇晃动画到点(或被「跳过动画」打断)后自动调 reveal 定奖;
 *   动画可跳过,服务端奖励确认(claim)不可跳过;
 * - prefers-reduced-motion:摇晃不播放,直接静态切换到 reveal 请求;
 * - 幂等键按「挂载 × 日期 × 动作」固定:同一轮重试复用同键(服务端同键重放),
 *   换一轮由服务端状态机兜底;claim 另有 in-flight 锁,按钮层面杜绝连点重复入账。
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import { ApiError, isOfflineError } from '../../lib/api/client'
import {
  beginOpenChestV2,
  claimChestV2,
  fetchDailyChestV2,
  revealChestV2,
  type ChestV2ActionView,
  type ChestV2View,
} from '../../lib/api/chests'
import type { ApiDeps } from '../../lib/api/practice'
import { randomId } from '../../lib/randomId'
import { announceSpiritDrop } from '../../lib/api/spiritCards'

/** 摇晃动画默认时长(毫秒);reduced-motion 时降为 0(静态切换)。 */
export const CHEST_OPENING_MS = 1500

export type ChestBusyAction = 'begin' | 'reveal' | 'claim' | null

export type UseChestV2Options = {
  /** 弹层打开/入口卡挂载时才拉取与推进;关闭时暂停计时器(状态由服务端保管)。 */
  active: boolean
  /** 指定日期(YYYY-MM-DD);缺省由服务端按用户时区取今日。 */
  date?: string
  timings?: { openingMs?: number }
  deps?: ApiDeps
  /** claim 成功(或幂等重放到已领取)后回调,宿主可据此刷新积分等展示。 */
  onClaimed?: (view: ChestV2ActionView) => void
}

export type UseChestV2Result = {
  view: ChestV2View | null
  /** loading=首次拉取中;error=拉取/动作失败(可重试);ready=有视图。 */
  status: 'loading' | 'ready' | 'error'
  /** 面向学习者的诚实错误提示(网络/服务端消息原文)。 */
  error: string | null
  busy: ChestBusyAction
  reducedMotion: boolean
  refresh: () => Promise<void>
  /** ready → 开启宝箱(begin-open)。 */
  begin: () => Promise<void>
  /** opening 中点「跳过动画」:直达 reveal,不自动 claim。 */
  skipOpening: () => void
  /** revealed → 收下奖励(claim);重复点击被 in-flight 锁与服务端幂等双重拦截。 */
  claim: () => Promise<void>
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  })
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = () => setReduced(media.matches)
    onChange()
    media.addEventListener?.('change', onChange)
    return () => media.removeEventListener?.('change', onChange)
  }, [])
  return reduced
}

export function useChestV2(options: UseChestV2Options): UseChestV2Result {
  const { active, date, deps, onClaimed } = options
  const openingMs = options.timings?.openingMs ?? CHEST_OPENING_MS
  const [view, setView] = useState<ChestV2View | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<ChestBusyAction>(null)
  const reducedMotion = usePrefersReducedMotion()

  /* 每个动作在「本次挂载 × 日期」内固定一个幂等键,重试复用同键。 */
  const keysRef = useRef<{ date: string | undefined; begin: string; reveal: string; claim: string } | null>(null)
  if (keysRef.current?.date !== date) {
    keysRef.current = { date, begin: randomId(), reveal: randomId(), claim: randomId() }
  }
  const revealInFlightRef = useRef(false)
  const claimInFlightRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const applyView = useCallback((next: ChestV2View | null) => {
    if (!mountedRef.current) return
    setView(next)
    setStatus(next ? 'ready' : 'error')
  }, [])

  const failSoft = useCallback((cause: unknown) => {
    if (!mountedRef.current) return
    const message = cause instanceof ApiError && cause.message
      ? cause.message
      : isOfflineError(cause)
        ? '网络好像开小差了，检查一下再试试'
        : '宝箱暂时没打开，稍后再试试'
    setError(message)
  }, [])

  const refresh = useCallback(async () => {
    setError(null)
    try {
      const next = await fetchDailyChestV2(date, deps ?? {})
      applyView(next)
    } catch (cause) {
      failSoft(cause)
      /* 已有视图时保留旧视图 + 错误提示;一张视图都没有才进 error 态。 */
      if (mountedRef.current) setStatus((prev) => (prev === 'ready' ? prev : 'error'))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date])

  /* 挂载/激活时拉取服务端视图(只读,绝不落写)。 */
  useEffect(() => {
    if (!active) return
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, date])

  const begin = useCallback(async () => {
    if (busy) return
    setBusy('begin')
    setError(null)
    try {
      const next = await beginOpenChestV2({ date }, { ...deps, idempotencyKey: keysRef.current?.begin })
      applyView(next)
    } catch (cause) {
      failSoft(cause)
      await refresh() // 409 等:以服务端视图纠正本地
    } finally {
      if (mountedRef.current) setBusy(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, date, refresh])

  const runReveal = useCallback(async () => {
    if (revealInFlightRef.current) return
    revealInFlightRef.current = true
    setBusy('reveal')
    setError(null)
    try {
      const next = await revealChestV2({ date }, { ...deps, idempotencyKey: keysRef.current?.reveal })
      applyView(next)
    } catch (cause) {
      failSoft(cause)
      await refresh()
    } finally {
      revealInFlightRef.current = false
      if (mountedRef.current) setBusy(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, refresh])

  const skipOpening = useCallback(() => {
    void runReveal()
  }, [runReveal])

  /* opening:摇晃动画结束后自动 reveal(不入账);reduced-motion 立即静态切换。
     关闭弹层(active=false)时暂停计时器,服务端保持 opening,重开后续播;
     reveal 失败(error 非空)时不自动重试,等用户点「再试一次」,避免断网时空转。 */
  useEffect(() => {
    if (!active || view?.state !== 'opening' || busy || error) return
    const delay = reducedMotion ? 0 : openingMs
    const timer = setTimeout(() => { void runReveal() }, delay)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, view?.state, busy, error, reducedMotion, openingMs, runReveal])

  const claim = useCallback(async () => {
    if (claimInFlightRef.current) return
    claimInFlightRef.current = true
    setBusy('claim')
    setError(null)
    try {
      const next = await claimChestV2({ date }, { ...deps, idempotencyKey: keysRef.current?.claim })
      applyView(next)
      if (next.spiritDrop && !next.alreadyClaimed) announceSpiritDrop(next.spiritDrop)
      if (next.state !== 'revealed') onClaimed?.(next)
    } catch (cause) {
      failSoft(cause)
      await refresh()
    } finally {
      claimInFlightRef.current = false
      if (mountedRef.current) setBusy(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, refresh])

  return { view, status, error, busy, reducedMotion, refresh, begin, skipOpening, claim }
}
