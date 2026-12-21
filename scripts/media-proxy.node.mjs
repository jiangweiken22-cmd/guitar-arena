import assert from 'node:assert/strict'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createServer, loadConfigFromFile } from 'vite'

test('开发服务器将私有图片代理到 API 并保留 Cookie、图片字节与 MIME', async () => {
  const bytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  let cookie
  const upstream = http.createServer((req, res) => {
    cookie = req.headers.cookie
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(bytes)
  })
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  let vite
  try {
    const configFile = fileURLToPath(new URL('../vite.config.ts', import.meta.url))
    const { config } = await loadConfigFromFile({ command: 'serve', mode: 'development' }, configFile)
    assert.ok(config.server?.proxy?.['/media'], '/media 缺少代理会错误返回 index.html，导致图片丢失')
    const proxy = Object.fromEntries(Object.entries(config.server.proxy).map(([prefix, options]) => [prefix, {
      ...options, target: `http://127.0.0.1:${upstream.address().port}`,
    }]))
    vite = await createServer({ configFile, logLevel: 'silent', server: { port: 0, strictPort: false, proxy } })
    await vite.listen()
    const response = await fetch(`http://127.0.0.1:${vite.httpServer.address().port}/media/learner/picture.png`, {
      headers: { cookie: 'tingxian_session=isolated-fixture' },
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
    assert.equal(cookie, 'tingxian_session=isolated-fixture')
  } finally {
    await vite?.close()
    await new Promise((resolve) => upstream.close(resolve))
  }
})
