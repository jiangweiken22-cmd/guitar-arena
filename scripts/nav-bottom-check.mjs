/**
 * §3 移动底部导航四视口验收(2026-10-03):
 * 竖屏 320×568 / 390×844 / 430×932:tab-bar 底边必须贴住视口底(±1px);
 * 横屏 844×390:桌面壳层,无悬浮底栏遮挡(tab-bar 不可见或壳层第三行存在)。
 * 用法:FOCUS_BASE=https://lianjita.com node scripts/nav-bottom-check.mjs
 */
import { launchCdpBrowser } from './regression-cdp.mjs'

const BASE = process.env.FOCUS_BASE ?? 'https://lianjita.com'
const USERNAME = process.env.FOCUS_USER ?? 'test'
const PASSWORD = process.env.FOCUS_PASS ?? 'test'

// 登录拿会话(底栏只在登录后出现)
const login = await fetch(`${BASE}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
})
if (!login.ok) throw new Error(`登录失败:${login.status}`)
const sid = (login.headers.get('set-cookie') ?? '').match(/tingxian_sid=([^;]+)/)?.[1]
if (!sid) throw new Error('没有拿到会话 cookie')
const VIEWPORTS = [
  { id: '320x568', width: 320, height: 568, mobile: true, expectFlush: true },
  { id: '390x844', width: 390, height: 844, mobile: true, expectFlush: true },
  { id: '430x932', width: 430, height: 932, mobile: true, expectFlush: true },
  /* 横屏:壳层第三行底栏(非隐藏),同样要求贴底 ±1px */
  { id: '844x390', width: 844, height: 390, mobile: false, expectFlush: true },
]

const browser = await launchCdpBrowser({ width: 430, height: 932 })
const failures = []
try {
  const target = browser.targets.find((t) => t.type === 'page')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  let seq = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  }
  const send = (method, params = {}) => new Promise((res) => {
    const id = ++seq
    pending.set(id, res)
    ws.send(JSON.stringify({ id, method, params }))
  })
  await new Promise((r) => { ws.onopen = r })
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable')
  await send('Network.setCookie', { name: 'tingxian_sid', value: sid, domain: new URL(BASE).hostname, path: '/', secure: true })
  for (const vp of VIEWPORTS) {
    await send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: 2, mobile: vp.mobile })
    await send('Page.navigate', { url: `${BASE}/#home` })
    await new Promise((r) => setTimeout(r, 2600))
    const result = await send('Runtime.evaluate', {
      expression: `(() => {
        const bar = document.querySelector('.tab-bar')
        if (!bar) return { found: false }
        const rect = bar.getBoundingClientRect()
        const style = getComputedStyle(bar)
        return { found: true, bottom: rect.bottom, innerHeight: window.innerHeight, display: style.display, position: style.position }
      })()`,
      returnByValue: true,
    })
    const value = result.result?.result?.value
    if (vp.expectFlush) {
      if (!value?.found || value.display === 'none') failures.push(`${vp.id}: 竖屏应显示底部标签栏`)
      else {
        const gap = Math.abs(value.bottom - value.innerHeight)
        console.log(`${vp.id}: tab-bar bottom=${value.bottom.toFixed(1)} innerHeight=${value.innerHeight} gap=${gap.toFixed(1)}px`)
        if (gap > 1) failures.push(`${vp.id}: 底栏未贴底,gap=${gap.toFixed(1)}px`)
      }
    } else {
      const gap = Math.abs(value.bottom - value.innerHeight)
      console.log(`${vp.id}: 横屏壳层底栏 bottom=${value.bottom.toFixed(1)} innerHeight=${value.innerHeight} gap=${gap.toFixed(1)}px`)
      if (!value?.found || value.display === 'none') failures.push(`${vp.id}: 横屏应显示壳层第三行底栏`)
      else if (gap > 1) failures.push(`${vp.id}: 横屏底栏未贴底,gap=${gap.toFixed(1)}px`)
    }
  }
  ws.close()
} finally {
  browser.process.kill()
}
if (failures.length) {
  console.error('NAV-BOTTOM FAIL:\n' + failures.join('\n'))
  process.exit(1)
}
console.log('NAV-BOTTOM PASS (4 viewports)')
