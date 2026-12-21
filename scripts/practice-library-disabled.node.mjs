import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { launchCdpBrowser } from './regression-cdp.mjs'

const readCss = (path) => readFileSync(`${process.cwd()}/${path}`, 'utf8')
const fixture = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${readCss('src/styles/stardew.css')}</style>
<style>${readCss('src/styles.css')}</style>
<style>${readCss('src/styles/duo-theme.css')}</style>
<style>${readCss('src/views/practice.css')}</style>
<main class="view-practice page"><section class="practice-library"><div class="practice-library-list">
<div class="practice-library-chip is-current">
<button type="button" class="practice-library-main" disabled aria-current="true">
<img class="practice-library-thumb" alt="" aria-hidden="true">
<span class="practice-library-text"><b>欢乐颂(贝多芬第九交响曲)</b><small class="practice-library-badge">♛ 当前曲目</small><small class="practice-library-tech">单音音高、空弦控制、旋律衔接、和弦弹奏</small></span>
<span class="practice-library-chevron" aria-hidden="true">›</span>
</button>
</div>
<div class="practice-library-chip">
<button type="button" class="practice-library-main">
<img class="practice-library-thumb" alt="" aria-hidden="true">
<span class="practice-library-text"><b>Do Re Mi</b><small>已练习 0 分钟</small><small class="practice-library-tech">技巧待识别</small></span>
<span class="practice-library-chevron" aria-hidden="true">›</span>
</button>
</div>
</div></section></main>
<button type="button" class="outside-disabled" disabled>其他禁用按钮</button>`

const hasBrowser = [process.env.TINGXIAN_BROWSER, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
  .some((path) => path && existsSync(path))

test('当前曲谱只淡化装饰图，文字、徽标、禁用行为和相邻可选卡保持正常', { skip: !hasBrowser, timeout: 60_000 }, async () => {
  const cdp = await launchCdpBrowser({ width: 375, height: 812 })
  const page = cdp.targets.find((target) => target.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let seq = 0
  const pending = new Map()
  ws.onmessage = (event) => {
    const data = JSON.parse(String(event.data))
    if (!data.id || !pending.has(data.id)) return
    const handlers = pending.get(data.id)
    pending.delete(data.id)
    if (data.error) handlers.reject(data.error)
    else handlers.resolve(data.result)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })

  try {
    await new Promise((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true })
    await send('Page.navigate', { url: `data:text/html;base64,${Buffer.from(fixture).toString('base64')}` })
    await new Promise((resolve) => setTimeout(resolve, 300))
    const response = await send('Runtime.evaluate', {
      expression: `(()=>{
        const read=(selector)=>{
          const element=document.querySelector(selector)
          if(!element)throw new Error('缺少元素: '+selector)
          const style=getComputedStyle(element)
          let effectiveOpacity=1
          for(let node=element;node;node=node.parentElement){
            effectiveOpacity*=Number(getComputedStyle(node).opacity)
            if(node.classList.contains('practice-library-main'))break
          }
          return {
            text:element.textContent.trim(),
            disabled:element.disabled,
            ariaCurrent:element.getAttribute('aria-current'),
            color:style.color,
            cursor:style.cursor,
            display:style.display,
            opacity:style.opacity,
            effectiveOpacity,
          }
        }
        return {
          current:read('.is-current .practice-library-main'),
          title:read('.is-current .practice-library-text > b'),
          badge:read('.is-current .practice-library-badge'),
          tech:read('.is-current .practice-library-tech'),
          thumb:read('.is-current .practice-library-thumb'),
          available:read('.practice-library-chip:not(.is-current) .practice-library-main'),
          availableTitle:read('.practice-library-chip:not(.is-current) .practice-library-text > b'),
          availableTech:read('.practice-library-chip:not(.is-current) .practice-library-tech'),
          availableThumb:read('.practice-library-chip:not(.is-current) .practice-library-thumb'),
          outsideDisabled:read('.outside-disabled'),
        }
      })()`,
      returnByValue: true,
    })
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text)
    const actual = response.result.value
    console.info(`PRACTICE_LIBRARY_DISABLED ${JSON.stringify(actual)}`)

    assert.equal(actual.current.disabled, true)
    assert.equal(actual.current.ariaCurrent, 'true')
    assert.equal(actual.current.cursor, 'default')
    assert.equal(actual.current.opacity, '1')
    assert.equal(actual.title.text, '欢乐颂(贝多芬第九交响曲)')
    assert.equal(actual.title.color, actual.availableTitle.color)
    assert.equal(actual.title.effectiveOpacity, actual.availableTitle.effectiveOpacity)
    assert.equal(actual.tech.text, '单音音高、空弦控制、旋律衔接、和弦弹奏')
    assert.equal(actual.tech.color, actual.availableTech.color)
    assert.equal(actual.tech.effectiveOpacity, actual.availableTech.effectiveOpacity)
    assert.equal(actual.badge.text, '♛ 当前曲目')
    assert.notEqual(actual.badge.display, 'none')
    assert.equal(actual.thumb.opacity, '0.48')
    assert.equal(actual.available.disabled, false)
    assert.equal(actual.available.cursor, 'pointer')
    assert.equal(actual.available.opacity, '1')
    assert.equal(actual.availableThumb.opacity, '1')
    assert.equal(actual.outsideDisabled.disabled, true)
    assert.equal(actual.outsideDisabled.opacity, '0.48')
  } finally {
    ws.close()
    await cdp.cleanup()
  }
})
