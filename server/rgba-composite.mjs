/** Shared alpha compositor: poster keeps its existing nearest sampling; cards use smooth RGBA. */
export function drawRgba(scene, source, { left, top, width, height, smooth = false, scale }) {
  for (let y = 0; y < height; y += 1) {
    const dy = top + y
    if (dy < 0 || dy >= scene.height) continue
    for (let x = 0; x < width; x += 1) {
      const dx = left + x
      if (dx < 0 || dx >= scene.width) continue
      let alpha = 0
      const color = [0, 0, 0]
      const sx = (x + 0.5) * (scale ? 1 / scale : source.width / width) - 0.5
      const sy = (y + 0.5) * (scale ? 1 / scale : source.height / height) - 0.5
      const samples = smooth ? [
        [Math.floor(sx), Math.floor(sy), (1 - (sx - Math.floor(sx))) * (1 - (sy - Math.floor(sy)))],
        [Math.ceil(sx), Math.floor(sy), (sx - Math.floor(sx)) * (1 - (sy - Math.floor(sy)))],
        [Math.floor(sx), Math.ceil(sy), (1 - (sx - Math.floor(sx))) * (sy - Math.floor(sy))],
        [Math.ceil(sx), Math.ceil(sy), (sx - Math.floor(sx)) * (sy - Math.floor(sy))],
      ] : [[Math.floor(sx + 0.5), Math.floor(sy + 0.5), 1]]
      for (const [px, py, weight] of samples) {
        const offset = (Math.max(0, Math.min(source.height - 1, py)) * source.width
          + Math.max(0, Math.min(source.width - 1, px))) * 4
        const a = source.data[offset + 3] / 255 * weight
        alpha += a
        for (let channel = 0; channel < 3; channel += 1) color[channel] += source.data[offset + channel] * a
      }
      if (!alpha) continue
      const target = (dy * scene.width + dx) * 4
      for (let channel = 0; channel < 3; channel += 1) scene.data[target + channel] = Math.round(color[channel] + scene.data[target + channel] * (1 - alpha))
      scene.data[target + 3] = 255
    }
  }
}
