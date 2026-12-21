import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { launchCdpBrowser } from './regression-cdp.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

async function waitReady(url, validate = () => true) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) })
      if (response.ok && await validate(response)) return
    } catch {}
    await sleep(100)
  }
  throw new Error(`服务未就绪: ${url}`)
}

const measure = `(()=>{
  const button=document.querySelector('.pbw-actions .pbw-btn-primary')
  const bar=button?.closest('.pbw-primary-action')
  const tab=document.querySelector('.tab-bar')
  const nav=document.querySelector('.nav')
  const history=document.querySelector('#poster-bundle-history')
  const workspace=document.querySelector('main.pbw')
  if(!button||!history||!workspace)return null
  const rect=button.getBoundingClientRect()
  const tabRect=tab?.getBoundingClientRect()
  const navRect=nav?.getBoundingClientRect()
  const historyRect=history.getBoundingClientRect()
  const x=rect.left+rect.width/2,y=rect.top+rect.height/2
  const hit=x>=0&&x<=innerWidth&&y>=0&&y<=innerHeight?document.elementFromPoint(x,y):null
  const tabVisible=Boolean(tabRect&&tabRect.width>0&&tabRect.height>0)
  const navVisible=Boolean(navRect&&navRect.width>0&&navRect.height>0)
  const main=document.querySelector('.app-main')
  const root=document.scrollingElement
  return {
    rect:{left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom,width:rect.width,height:rect.height},
    position:getComputedStyle(button).position,
    barPosition:bar?getComputedStyle(bar).position:null,
    viewport:{width:innerWidth,height:innerHeight},
    visible:rect.left>=0&&rect.right<=innerWidth+1&&rect.top>=0&&rect.bottom<=innerHeight+1,
    centerHit:Boolean(hit&&button.contains(hit)),
    hit:hit?hit.tagName+'.'+String(hit.className):null,
    aboveTab:!tabVisible||rect.bottom<=tabRect.top+1,
    tabTop:tabVisible?tabRect.top:null,
    navRect:navVisible?{left:navRect.left,top:navRect.top,right:navRect.right,bottom:navRect.bottom}:null,
    navIntersect:Boolean(navVisible&&rect.left<navRect.right&&rect.right>navRect.left&&rect.top<navRect.bottom&&rect.bottom>navRect.top),
    history:{top:historyRect.top,bottom:historyRect.bottom},
    historyVisible:historyRect.left>=0&&historyRect.right<=innerWidth+1&&historyRect.top>=0&&historyRect.bottom<=innerHeight+1,
    buttonHistoryOverlap:rect.left<historyRect.right&&rect.right>historyRect.left&&rect.top<historyRect.bottom&&rect.bottom>historyRect.top,
    contentClear:historyRect.bottom<=rect.top+1,
    paddingBottom:parseFloat(getComputedStyle(workspace).paddingBottom),
    bottomGap:innerHeight-historyRect.bottom,
    scrollTop:Math.max(root?.scrollTop??0,main?.scrollTop??0),
    maxScroll:Math.max(root?root.scrollHeight-root.clientHeight:0,main?main.scrollHeight-main.clientHeight:0),
    overflow:(root?.scrollWidth??0)>innerWidth+1,
  }
})()`

test('海报主生成动作在移动竖屏与紧凑横屏持续可达，桌面保持非固定布局', async (t) => {
  assert.ok(existsSync('dist/index.html'), '先运行 npm run build，确保测试覆盖当前源码')
  const work = mkdtempSync(path.join(tmpdir(), 'tingxian-poster-action-'))
  const children = []
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(MOONSHOT|KIMI|MINIMAX)_/i.test(key) || key === 'NODE_OPTIONS') delete env[key]
  }
  let cdp
  let ws
  try {
    const apiPort = await freePort()
    const distPort = await freePort()
    const api = `http://127.0.0.1:${apiPort}`
    const base = `http://127.0.0.1:${distPort}/`
    children.push(spawn(process.execPath, ['server/server.mjs'], {
      env: { ...env, API_HOST: '127.0.0.1', API_PORT: String(apiPort), TINGXIAN_DB: path.join(work, 'test.db'), MEDIA_DIR: path.join(work, 'media') },
      stdio: 'ignore',
    }))
    await waitReady(`${api}/api/health`)
    children.push(spawn(process.execPath, ['scripts/serve-dist.mjs', '--port', String(distPort), '--target', api], { env, stdio: 'ignore' }))
    await waitReady(`${base}__serve_dist_ping`, async (response) => (await response.json()).marker === 'serve-dist')

    cdp = await launchCdpBrowser({ env, timeoutMs: 30_000 })
    const page = cdp.targets.find((target) => target.type === 'page')
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    let sequence = 0
    const pending = new Map()
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data)
      if (!message.id || !pending.has(message.id)) return
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(JSON.stringify(message.error)))
      else resolve(message.result)
    }
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++sequence
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
      return result.result?.value
    }
    const waitFor = async (fn, label, timeout = 15_000) => {
      const started = Date.now()
      while (Date.now() - started < timeout) {
        if (await fn()) return
        await sleep(100)
      }
      throw new Error(`等待超时: ${label}`)
    }
    const waitText = (text) => waitFor(async () => (await evaluate('document.body?.innerText??""')).includes(text), text)
    const fill = (label, value) => evaluate(`(()=>{
      const input=document.querySelector('input[aria-label=${JSON.stringify(label)}]')
      if(!input)return false
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)})
      input.dispatchEvent(new Event('input',{bubbles:true}))
      return true
    })()`)
    const clickText = (text) => evaluate(`(()=>{
      const button=[...document.querySelectorAll('button')].find((item)=>!item.disabled&&item.textContent.trim()===${JSON.stringify(text)})
      if(!button)return false
      button.click()
      return true
    })()`)

    await send('Page.enable')
    await send('Runtime.enable')
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.__posterBundlePosts=0;
      const originalFetch=window.fetch;
      window.fetch=function(input,init){
        const url=typeof input==='string'?input:input instanceof URL?input.href:input?.url??'';
        const method=(init?.method??(typeof input==='object'?input?.method:'GET')??'GET').toUpperCase();
        if(url.includes('/api/v1/posters/bundle')&&method==='POST')window.__posterBundlePosts+=1;
        return originalFetch.apply(this,arguments);
      };
    ` })
    await send('Page.navigate', { url: base })
    await waitFor(async () => await evaluate('Boolean(document.querySelector(\'input[aria-label="用户名"]\'))'), '登录表单')
    assert.ok(await fill('用户名', 'test'))
    assert.ok(await fill('密码', 'test'))
    assert.ok(await evaluate(`(()=>{const button=document.querySelector('button.login-submit');if(!button||button.disabled)return false;button.click();return true})()`))
    await waitText('稍后设置')
    assert.ok(await clickText('稍后设置'))
    await waitFor(async () => await evaluate('Boolean(document.querySelector(\'.app-shell\'))'), '应用壳层')

    for (const viewport of [
      { name: '375×812 顶部与深滚', width: 375, height: 812 },
      { name: '844×390 顶部与深滚', width: 844, height: 390 },
    ]) {
      await t.test(viewport.name, async (subtest) => {
        await send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: true })
        await send('Page.navigate', { url: `${base}#poster` })
        await waitText('海报双卡工作区')
        await evaluate('document.fonts?.ready')
        const top = await evaluate(measure)
        assert.ok(top, '工作区与主按钮已渲染')
        subtest.diagnostic(`顶部 ${JSON.stringify(top)}`)
        const deep = await evaluate(`(async()=>{
          const root=document.scrollingElement,main=document.querySelector('.app-main')
          if(root)root.scrollTop=root.scrollHeight
          if(main)main.scrollTop=main.scrollHeight
          await new Promise(requestAnimationFrame)
          await new Promise(requestAnimationFrame)
          return ${measure}
        })()`)
        subtest.diagnostic(`深滚 ${JSON.stringify(deep)}`)
        assert.ok(top.visible, `顶部主按钮应在视口内，实际 rect=${JSON.stringify(top.rect)}`)
        assert.ok(top.centerHit, `顶部中心应命中主按钮，实际命中 ${top.hit}`)
        assert.ok(top.aboveTab, `顶部主按钮底边 ${top.rect.bottom} 应不低于底部 tab 顶边 ${top.tabTop}`)
        assert.ok(deep.scrollTop>0&&deep.maxScroll>0, '应实际进入深滚位置')
        assert.ok(deep.visible, `深滚主按钮应在视口内，实际 rect=${JSON.stringify(deep.rect)}`)
        assert.ok(deep.centerHit, `深滚中心应命中主按钮，实际命中 ${deep.hit}`)
        assert.ok(deep.aboveTab, `深滚主按钮底边 ${deep.rect.bottom} 应不低于底部 tab 顶边 ${deep.tabTop}`)
        assert.ok(deep.contentClear, `历史末尾底边 ${deep.history.bottom} 应可滚到主按钮顶边 ${deep.rect.top} 之上`)
        assert.equal(deep.overflow, false, '不应引入横向溢出')
      })
    }

    for (const viewport of [
      { name: '768×1024 平板侧栏与底部留白', width: 768, height: 1024 },
      { name: '1024×768 平板侧栏与底部留白', width: 1024, height: 768 },
    ]) {
      await t.test(viewport.name, async (subtest) => {
        await send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: true })
        await send('Page.navigate', { url: `${base}#poster` })
        await waitText('海报双卡工作区')
        await evaluate('document.fonts?.ready')
        const top = await evaluate(measure)
        assert.ok(top, '工作区与主按钮已渲染')
        subtest.diagnostic(`顶部 ${JSON.stringify(top)}`)
        const deep = await evaluate(`(async()=>{
          const root=document.scrollingElement,main=document.querySelector('.app-main')
          if(root)root.scrollTop=root.scrollHeight
          if(main)main.scrollTop=main.scrollHeight
          await new Promise(requestAnimationFrame)
          await new Promise(requestAnimationFrame)
          return ${measure}
        })()`)
        subtest.diagnostic(`深滚 ${JSON.stringify(deep)}`)
        assert.equal(top.navIntersect, false, `顶部按钮不得与 .nav 相交：button=${JSON.stringify(top.rect)} nav=${JSON.stringify(top.navRect)}`)
        assert.equal(deep.navIntersect, false, `深滚按钮不得与 .nav 相交：button=${JSON.stringify(deep.rect)} nav=${JSON.stringify(deep.navRect)}`)
        assert.ok(deep.scrollTop>0&&deep.maxScroll>0, '应实际进入深滚位置')
        assert.ok(deep.historyVisible, `历史末尾应完整可见，实际 ${JSON.stringify(deep.history)}`)
        assert.equal(deep.buttonHistoryOverlap, false, '主按钮不得遮住历史内容')
        assert.ok(deep.paddingBottom<=80, `无底部 tab 时不应保留固定按钮额外空档，实际 paddingBottom=${deep.paddingBottom}`)
        assert.ok(Math.abs(deep.bottomGap-deep.paddingBottom)<=2, `底部实际空档 ${deep.bottomGap} 应仅来自工作区预留 ${deep.paddingBottom}`)
        assert.equal(deep.overflow, false, '不应引入横向溢出')
      })
    }

    await t.test('1280 桌面不新增固定覆盖层', async (subtest) => {
      await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
      await send('Page.navigate', { url: `${base}#poster` })
      await waitText('海报双卡工作区')
      const desktop = await evaluate(measure)
      subtest.diagnostic(JSON.stringify(desktop))
      assert.ok(desktop)
      assert.notEqual(desktop.position, 'fixed')
      assert.notEqual(desktop.barPosition, 'fixed')
      assert.equal(desktop.overflow, false)
    })
    assert.equal(await evaluate('window.__posterBundlePosts'), 0, '布局测试不得触发海报生成')
  } finally {
    if (ws) ws.close()
    if (cdp) await cdp.cleanup()
    for (const child of children) {
      try { child.kill('SIGKILL') } catch {}
    }
    rmSync(work, { recursive: true, force: true })
  }
})
