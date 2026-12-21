/** Ken's personal artwork is served only through the session-gated API. */
export const isPrivateGeneratedAsset = (name) =>
  /(?:^|[._-])yiyi(?:[._-]|$)|^comic-character-(?:pangda|yiyi-queen)-design25-20261008\.png$|^(?:chapter-banner-castle|adventure-map-(?:desktop|mobile))-20260918\.jpg$/i.test(name)

export function removePrivateGeneratedAssets(dist, fs, path) {
  const generated = path.join(dist, 'assets/generated')
  for (const name of fs.readdirSync(generated)) {
    if (isPrivateGeneratedAsset(name)) fs.rmSync(path.join(generated, name), { force: true })
  }
  if (fs.readdirSync(generated).some(isPrivateGeneratedAsset)) {
    throw new Error('私有角色素材仍在公开 dist 中，停止发布')
  }
}
