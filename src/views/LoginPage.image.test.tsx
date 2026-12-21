import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FALLBACK_SCENE_IMAGE_URI, installImageFallback } from '../lib/imageFallback'
import { AuthGate } from './LoginPage'

/* The public login surface is reachable before any score/session storage. */
describe('登录页响应式图片失败恢复', () => {
  it('手机主图失败后仍能进入旧图与最终场景占位，不被旧失败标记锁死', () => {
    installImageFallback(document)
    const { container } = render(<AuthGate onSuccess={() => undefined} />)
    const scene = container.querySelector<HTMLImageElement>('.login-art-scene')!
    const source = container.querySelector<HTMLSourceElement>('picture > source')!
    const legacy = './assets/generated/login-scene-desktop-20260928-v1.png'
    expect(scene).toHaveAttribute('src', './assets/generated/login-scene-desktop-20261108.webp')

    fireEvent.error(scene)
    expect(scene).toHaveAttribute('src', legacy)
    expect(source).toHaveAttribute('srcset', './assets/generated/login-scene-mobile-20260928-v1.png')

    fireEvent.error(scene)
    expect(scene).toHaveAttribute('src', FALLBACK_SCENE_IMAGE_URI)
    expect(container.querySelector('picture > source')).toBeNull()
  })
})
