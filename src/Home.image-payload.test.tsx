import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { Home } from './views/Home'
import { beginSession, updateAccount } from './domain/accounts'
import { createProgress } from './domain/progress'
import { clearLocalData } from './lib/db'
import * as alpha from './lib/alphaCutout'
import { FALLBACK_IMAGE_URI, FALLBACK_SCENE_IMAGE_URI, installImageFallback } from './lib/imageFallback'

const generated = `${process.cwd()}/public/assets/generated/`
const manifest = JSON.parse(readFileSync(`${process.cwd()}/docs/home-image-derivatives-20261018.json`, 'utf8')) as {
  entries: Array<{ source: string; sourceSha256: string; sourceBytes: number; file: string; sha256: string; bytes: number; dimensions: number[] }>
}
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const props = {
  update: vi.fn(), onView: vi.fn(), celebration: null, onCelebrationDone: vi.fn(),
  stageReaction: null, onChangeScore: vi.fn(), onMakeShowPoster: vi.fn(), onOpenCharacters: vi.fn(),
}

beforeEach(async () => {
  await clearLocalData()
  beginSession('test')
  updateAccount('test', (account) => ({ ...account, profile: { childName: '测试', favorites: '音乐', storyPackId: 'default-six', storyline: '', onboarded: true, goal: { dailyMinutes: 10, weeklySessions: 5 }, world: undefined } }))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('默认IP场景首页也渲染场景背景（不再留奶油平底），切换主题保留主角节点', async () => {
  /* 2026-10-19 用户口径变更：默认账号首页 hero 必须有场景背景。
     旧断言（.sd-stage-bg 为 null + .home-hero-flat 存在）已按新口径反转；
     平底只作为「场景没有素材」时的兜底保留。 */
  const view = render(<Home {...props} progress={{ ...createProgress(), stageBgId: 'scene-musicroom' }} />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
  expect(view.container.querySelector('.sd-stage-bg')).toHaveAttribute('src', './assets/generated/scene-musicroom-desktop-20261108.webp')
  expect(view.container.querySelector('.sd-stage-bg')).toHaveAttribute('fetchpriority', 'high')
  expect(view.container.querySelector('.home-hero-flat')).toBeNull()
  const protagonist = view.container.querySelector('[data-stage-protagonist]')
  expect(protagonist).toBeInTheDocument()
  view.rerender(<Home {...props} progress={{ ...createProgress(), stageBgId: 'stage-starship' }} />)
  await waitFor(() => expect(view.container.querySelector('.sd-stage-bg')).toHaveAttribute('src', './assets/generated/account-cover-starship-20260928-v1.jpg'))
  expect(view.container.querySelector('[data-stage-protagonist]')).toBe(protagonist)
})

it('首页精简首屏位图且不启动缩略图cutout hook，图片加载失败保留全局兜底', async () => {
  const cutout = vi.spyOn(alpha, 'useCutoutUrl')
  const view = render(<Home {...props} progress={createProgress()} />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
  const thumbnails = manifest.entries.filter((entry) => entry.dimensions[0] === 192)
  for (const entry of thumbnails) {
    expect(cutout.mock.calls.some(([src]) => src?.includes(entry.file))).toBe(false)
  }
  installImageFallback(view.container.ownerDocument)
  const sceneBg = view.container.querySelector<HTMLImageElement>('.sd-stage-bg')!
  expect(sceneBg).toHaveAttribute('decoding', 'async')
  expect(sceneBg).toHaveAttribute('data-image-fallback', 'scene')
  fireEvent.error(sceneBg)
  expect(sceneBg.src).toBe(FALLBACK_SCENE_IMAGE_URI)

  const contentProbe = view.container.ownerDocument.createElement('img')
  contentProbe.setAttribute('data-image-fallback', 'content')
  view.container.appendChild(contentProbe)
  fireEvent.error(contentProbe)
  expect(contentProbe.src).toBe(FALLBACK_IMAGE_URI)
})

it('七张派生与源SHA可审计，原图未被改写，发布资源总字节下降且尺寸受限', () => {
  expect(manifest.entries).toHaveLength(7)
  for (const entry of manifest.entries) {
    if (existsSync(generated + entry.source)) {
      const source = readFileSync(generated + entry.source)
      expect(sha(source)).toBe(entry.sourceSha256)
    }
    const derived = readFileSync(generated + entry.file)
    expect(sha(derived)).toBe(entry.sha256)
    expect(derived.length).toBe(entry.bytes)
    expect(derived.subarray(0, 4).toString()).toBe('RIFF')
    expect(derived.subarray(8, 12).toString()).toBe('WEBP')
    expect(entry.bytes).toBeLessThan(entry.sourceBytes / 8)
  }
  expect(manifest.entries.reduce((sum, entry) => sum + entry.bytes, 0)).toBeLessThan(300_000)
  expect(manifest.entries.find((entry) => entry.file.includes('chapter-banner'))?.dimensions).toEqual([1440, 617])
})

it('登录和默认琴房主图使用新文件名的轻量 WebP，保留原图作为回退', () => {
  const pairs = [
    ['login-scene-desktop-20260928-v1.png', 'login-scene-desktop-20261108.webp'],
    ['scene-musicroom-desktop-20260926-v4.png', 'scene-musicroom-desktop-20261108.webp'],
    ['scene-musicroom-mobile-20260926-v4.png', 'scene-musicroom-mobile-20261108.webp'],
  ]
  for (const [source, optimized] of pairs) {
    const bytes = readFileSync(generated + optimized)
    expect(bytes.subarray(0, 4).toString()).toBe('RIFF')
    expect(bytes.subarray(8, 12).toString()).toBe('WEBP')
    expect(statSync(generated + optimized).size).toBeLessThan(statSync(generated + source).size / 10)
  }
})
