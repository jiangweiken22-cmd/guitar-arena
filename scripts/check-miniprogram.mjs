import { readFile } from 'node:fs/promises'

const files = [
  'app.json',
  'project.config.json',
  'sitemap.json',
  'pages/index/index.json',
  'pages/practice/practice.json',
  'pages/skills/skills.json',
  'pages/poster/poster.json',
]

for (const file of files) JSON.parse(await readFile(new URL(`../miniprogram/${file}`, import.meta.url), 'utf8'))

const practice = await readFile(new URL('../miniprogram/pages/practice/practice.wxml', import.meta.url), 'utf8')
if (practice.includes('bindtap="{{')) throw new Error('小程序事件绑定不能使用动态 WXML 属性')

const practiceScript = await readFile(new URL('../miniprogram/pages/practice/practice.js', import.meta.url), 'utf8')
for (const marker of ['chooseScore', 'wx.chooseMessageFile', 'previewScore', 'wx.openDocument', 'wx.previewImage', 'startTimer', 'stopTimer', 'resetTimer', 'scorePath']) {
  if (!practiceScript.includes(marker)) throw new Error(`看谱计时缺少 ${marker}`)
}

const catalogSource = await readFile(new URL('../src/domain/progress.ts', import.meta.url), 'utf8')
const shopSource = await readFile(new URL('../miniprogram/pages/index/index.js', import.meta.url), 'utf8')
const webCatalog = [...catalogSource.match(/export const SHOP_ITEMS = \[([\s\S]*?)\] as const/)?.[1].matchAll(/\{ id: '([^']+)', kind: '[^']+', name: '([^']+)', price: (\d+) \}/g) ?? []]
const miniCatalog = [...shopSource.match(/const SHOP_PREVIEW = \[([\s\S]*?)\]/)?.[1].matchAll(/\{ id: '([^']+)', kind: '[^']+', kindClass: '[^']*', name: '([^']+)', price: (\d+) \}/g) ?? []]
if (!webCatalog.length || JSON.stringify(webCatalog.map((row) => row.slice(1, 4))) !== JSON.stringify(miniCatalog.map((row) => row.slice(1, 4)))) {
  throw new Error('小程序装扮预览与 Web/PWA 商品目录不一致')
}

const platformSources = await Promise.all([
  'app.json',
  'pages/index/index.wxml',
  'pages/practice/practice.json',
  'pages/practice/practice.js',
  'pages/practice/practice.wxml',
  'pages/practice/practice.wxss',
  'pages/skills/skills.js',
  'pages/skills/skills.wxml',
  'pages/poster/poster.js',
  'README.md',
].map((file) => readFile(new URL(`../miniprogram/${file}`, import.meta.url), 'utf8')))
const forbidden = ['wx.getRecorderManager', 'wx.authorize', 'scope.record', 'wx.openSetting', 'openSettings', '麦克风', '录音', '跟弹']
for (const marker of forbidden) {
  if (platformSources.some((source) => source.includes(marker))) throw new Error(`小程序不得包含非 Web 音频能力或语义：${marker}`)
}

const posterScript = await readFile(new URL('../miniprogram/pages/poster/poster.js', import.meta.url), 'utf8')
for (const marker of ['/api/poster/tasks/', 'wx.downloadFile', 'timeout:', 'statusCode', 'attempt >= 30']) {
  if (!posterScript.includes(marker)) throw new Error(`海报演示缺少 ${marker}`)
}
if (posterScript.includes('?.')) throw new Error('小程序演示避免可选链以兼容较旧基础库')

console.log(`miniprogram scaffold OK (${files.length} JSON files)`)
