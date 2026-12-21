import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const asset = (name: string) => resolve(dirname(fileURLToPath(import.meta.url)), '../public', name)

async function pngMeta(name: string) {
  const bytes = await readFile(asset(name))
  return {
    signature: bytes.subarray(0, 8).toString('hex'),
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    colorType: bytes[25],
    length: bytes.length,
  }
}

describe('PWA assets', () => {
  it('ships a pure-vector PickStar SVG favicon and high-res PickStar install icons', async () => {
    const svg = await readFile(asset('favicon.svg'), 'utf8')
    expect(svg).toContain('<svg')
    expect(svg).toContain('pickstar-shield')
    expect(svg).not.toContain('<image')

    const pwa192 = await pngMeta('pwa-192.png')
    expect(pwa192).toMatchObject({ signature: '89504e470d0a1a0a', width: 192, height: 192, colorType: 6 })
    expect(pwa192.length).toBeGreaterThan(5_000)

    const pwa512 = await pngMeta('pwa-512.png')
    expect(pwa512).toMatchObject({ signature: '89504e470d0a1a0a', width: 512, height: 512, colorType: 6 })
    expect(pwa512.length).toBeGreaterThan(15_000)

    const maskable = await pngMeta('pwa-maskable-512.png')
    expect(maskable).toMatchObject({ signature: '89504e470d0a1a0a', width: 512, height: 512 })
    expect(maskable.length).toBeGreaterThan(15_000)
  })

  it('uses the high-res PickStar transparent crest as the shared 512px RGBA brand mark', async () => {
    const brand = await pngMeta('brand-mark.png')
    expect(brand).toMatchObject({
      signature: '89504e470d0a1a0a',
      width: 512,
      height: 512,
      colorType: 6,
    })
    expect(brand.length).toBeGreaterThan(15_000)
  })

  it('keeps manifest.webmanifest and index.html brand-v16 icons synchronized and present', async () => {
    const manifest = JSON.parse(await readFile(asset('manifest.webmanifest'), 'utf8')) as {
      icons: Array<{ src: string; sizes: string }>
    }
    expect(manifest.icons.length).toBeGreaterThanOrEqual(3)
    for (const icon of manifest.icons) {
      const rel = icon.src.replace(/^\//, '')
      const [w, h] = icon.sizes.split('x').map(Number)
      const meta = await pngMeta(rel)
      expect(meta.signature).toBe('89504e470d0a1a0a')
      expect({ width: meta.width, height: meta.height }).toEqual({ width: w, height: h })
    }

    const html = await readFile(resolve(dirname(fileURLToPath(import.meta.url)), '../index.html'), 'utf8')
    expect(html).toContain('href="/assets/brand-v16-favicon.png"')
    expect(html).toContain('href="/assets/brand-v16-apple.png"')
    expect(await pngMeta('assets/brand-v16-favicon.png')).toMatchObject({ width: 64, height: 64, colorType: 6 })
    expect(await pngMeta('assets/brand-v16-apple.png')).toMatchObject({ width: 180, height: 180 })
    expect(await pngMeta('assets/brand-v16-mark.png')).toMatchObject({ width: 512, height: 512, colorType: 6 })
  })

  it('links the favicon instead of letting browsers request a missing favicon.ico', async () => {
    await expect(readFile(resolve(dirname(fileURLToPath(import.meta.url)), '../index.html'), 'utf8')).resolves.toContain('href="/favicon.svg"')
  })

  it('declares the current installable-web-app capability meta tag', async () => {
    await expect(readFile(resolve(dirname(fileURLToPath(import.meta.url)), '../index.html'), 'utf8')).resolves.toContain('name="mobile-web-app-capable" content="yes"')
  })
})
