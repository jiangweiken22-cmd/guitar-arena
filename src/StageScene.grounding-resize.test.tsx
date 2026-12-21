import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { alignStageAvatarFeet } from './lib/alphaCutout'
import { useStageCanvasScale } from './views/shared'

vi.mock('./lib/alphaCutout', async (original) => ({
  ...await original<typeof import('./lib/alphaCutout')>(),
  alignStageAvatarFeet: vi.fn(),
}))

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('即使浏览器帧先于 React 提交，仍按提交后的图像尺寸校正脚底', () => {
  let resize: (() => void) | undefined
  let sequence = 0
  const frames = new Map<number, FrameRequestCallback>()
  const disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect = disconnect
  })
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { frames.set(++sequence, callback); return sequence }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => { frames.delete(id) }))
  let stageWidth = 390
  let stageHeight = 390
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => stageWidth)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => stageHeight)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return Number.parseFloat(this.style.width) || 0 })
  const measured: number[] = []
  vi.mocked(alignStageAvatarFeet).mockImplementation(image => { measured.push(image.offsetWidth) })
  function Harness() {
    const [ref, scale, x, y] = useStageCanvasScale(true)
    return <div ref={ref} className="sd-hero-scene"><div style={{ transform: `translate(${x}px, ${y}px) scale(${scale})` }}><img data-stage-protagonist="true" style={{ width: scale > 1 ? 339 : 270 }} /></div></div>
  }
  const mounted = render(<Harness />)
  act(() => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(0)) })
  expect(measured.at(-1)).toBe(270)
  stageWidth = 1440; stageHeight = 900
  act(() => {
    resize?.(); resize?.()
    // A frame is not a commit boundary: flush it before React applies scale.
    const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(0))
    expect(mounted.container.querySelector('img')?.style.width).toBe('270px')
  })
  expect(mounted.container.querySelector('img')?.style.width).toBe('339px')
  expect(measured.at(-1)).toBe(339)
  stageWidth = 390; stageHeight = 390
  act(() => { resize?.(); const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(0)) })
  expect(measured.at(-1)).toBe(270)
  const callsBeforeUnmount = measured.length
  mounted.unmount()
  expect(frames.size).toBe(0)
  expect(disconnect).toHaveBeenCalledOnce()
  expect(measured).toHaveLength(callsBeforeUnmount)
})

it('非 cover 舞台不进行首页脚底补测', () => {
  vi.mocked(alignStageAvatarFeet).mockClear()
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390)
  function Harness() {
    const [ref, scale] = useStageCanvasScale(false)
    return <div ref={ref}><img data-stage-protagonist="true" style={{ width: scale * 420 }} /></div>
  }
  render(<Harness />)
  expect(alignStageAvatarFeet).not.toHaveBeenCalled()
})
