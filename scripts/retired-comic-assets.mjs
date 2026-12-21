/** Build/deploy outputs must not expose retired comic demonstration media. */
export const isRetiredComicGeneratedAsset = (name) =>
  /^comic-sample-panel[12]-20260917\.png$|^comic-character-(?:pangda|yiyi-queen)-design25-20261008\.png$|^avatar-legacy-(?:rainbow-kitty|phantom-kitty|little-cloud|messy-cloud)-fullframe-20261002\.png$/i.test(name)

export function removeRetiredComicAssets(dist, fs, path) {
  fs.rmSync(path.join(dist, 'assets/demo/comic-design-image-2.5'), { recursive: true, force: true })
  const generated = path.join(dist, 'assets/generated')
  if (!fs.existsSync(generated)) return
  for (const name of fs.readdirSync(generated)) {
    if (isRetiredComicGeneratedAsset(name)) fs.rmSync(path.join(generated, name), { force: true })
  }
}
