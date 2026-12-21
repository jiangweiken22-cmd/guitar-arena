import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { launchCdpBrowser } from './regression-cdp.mjs'

const adminCssText = readFileSync(new URL('../src/components/admin/admin.css', import.meta.url), 'utf8')
const adminShellCssText = readFileSync(new URL('../src/components/admin/admin-shell-i18n.css', import.meta.url), 'utf8')
const usersTableFixture = `<!doctype html><meta charset="utf-8"><style>*,*::before,*::after{box-sizing:border-box}body{margin:0}</style><style>${adminCssText}</style><style>${adminShellCssText}</style>
<div class="admin-v2"><section class="admin-page admin-users-page" style="width:966px"><div class="admin-cols"><div class="admin-main-col"><div class="sd-panel admin-panel"><div class="admin-table-wrap"><table class="admin-table">
<thead><tr><th class="admin-check-cell"><label class="admin-check"><input type="checkbox"></label></th><th>账号</th><th>角色</th><th>状态</th><th>积分</th><th>练习总时长</th><th>创建时间</th><th>操作</th></tr></thead>
<tbody><tr><td class="admin-check-cell"><label class="admin-check"><input type="checkbox"></label></td><td data-label="账号"><span class="admin-user-cell"><span class="admin-user-cell-avatar">K</span><span class="admin-user-cell-meta"><b>ken</b><small>Ken（演示）</small></span></span></td><td data-label="角色"><span class="admin-badge admin-badge-role-admin">管理员</span><span class="admin-badge admin-badge-role-learner">学员</span></td><td data-label="状态"><span class="admin-badge admin-badge-ok">正常</span></td><td data-label="积分">36</td><td data-label="练习总时长">4 小时 14 分钟</td><td data-label="创建时间">2026-09-14 03:46:29</td><td class="admin-actions" data-label="操作"><button class="quiet">停用</button><button class="quiet">重置密码</button><button class="quiet">更多</button><button class="quiet danger">删除</button></td></tr></tbody>
</table></div></div></div></div></section></div>`

test('1280px 下后导入样式也不会把操作列推出容器，所有操作可见且可命中', { timeout: 60_000 }, async () => {
  const cdp = await launchCdpBrowser({ width: 1280, height: 900 })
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
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url: `data:text/html;base64,${Buffer.from(usersTableFixture).toString('base64')}` })
    await new Promise((resolve) => setTimeout(resolve, 300))
    const expression = `(()=>{const wrap=document.querySelector('.admin-table-wrap');const table=wrap.querySelector('table');const cell=table.tBodies[0].rows[0].lastElementChild;const right=(el)=>el.getBoundingClientRect().right;return {wrapperClientWidth:wrap.clientWidth,wrapperScrollWidth:wrap.scrollWidth,wrapperRight:right(wrap),tableWidth:table.getBoundingClientRect().width,tableMinWidth:getComputedStyle(table).minWidth,operationRight:right(cell),buttons:[...cell.querySelectorAll('button')].map((button)=>{const rect=button.getBoundingClientRect();const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);return {label:button.textContent,within:rect.right<=right(wrap)+1,hitTarget:button===hit||button.contains(hit)}})}})()`
    const response = await send('Runtime.evaluate', { expression, returnByValue: true })
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text)
    const layout = response.result.value

    assert.ok(layout.wrapperScrollWidth <= layout.wrapperClientWidth + 1, JSON.stringify(layout))
    assert.ok(layout.tableWidth <= layout.wrapperClientWidth + 1, JSON.stringify(layout))
    assert.ok(layout.operationRight <= layout.wrapperRight + 1, JSON.stringify(layout))
    assert.deepEqual(layout.buttons, [
      { label: '停用', within: true, hitTarget: true },
      { label: '重置密码', within: true, hitTarget: true },
      { label: '更多', within: true, hitTarget: true },
      { label: '删除', within: true, hitTarget: true },
    ])
  } finally {
    ws.close()
    await cdp.cleanup()
  }
})
