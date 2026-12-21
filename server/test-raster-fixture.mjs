import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'

// Real encoded pixels: header-only fixtures hide broken-image success paths.
const cache = new Map()
export function rasterFixture(format, width = 512, height = 512) {
  const key = `${format}-${width}-${height}`
  if (!cache.has(key)) {
    const image = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    cache.set(key, format === 'jpg' ? jpeg.encode(image, 60).data : PNG.sync.write(image))
  }
  return cache.get(key)
}
