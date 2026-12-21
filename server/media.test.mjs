/** /media 私有媒体路由:鉴权、用户隔离、admin 例外、占位公开、路径穿越拒绝、安全响应头。 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, existsSync, readdirSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { seedAccounts } from './seed.mjs'

let dir
let db
let server
let base

function mediaFile(rel, content = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>') {
  const full = join(dir, rel)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, content)
}

function loginCookie(res) {
  return (res.headers.get('set-cookie') ?? '').split(';')[0]
}

async function login(username, password) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }),
  })
  assert.equal(res.status, 200)
  return loginCookie(res)
}

async function register(username) {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'secret66' }),
  })
  assert.equal(res.status, 201)
  return { cookie: loginCookie(res), userId: (await res.json()).user.id }
}

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tingxian-media-'))
  process.env.MEDIA_DIR = dir
  db = openDatabase(':memory:')
  seedAccounts(db)
  server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

test.afterEach(async () => {
  server.close()
  db.close()
  delete process.env.MEDIA_DIR
  rmSync(dir, { recursive: true, force: true })
})

test('属主可读自己的素材,带安全响应头', async () => {
  const { cookie, userId } = await register('mei')
  mediaFile(`${userId}/w1/character-base-idle.svg`)
  const res = await fetch(`${base}/media/${userId}/w1/character-base-idle.svg`, { headers: { cookie } })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /image\/svg/)
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'")
  assert.match(res.headers.get('cache-control'), /private/)
})

test('其他用户读不到(404 防枚举),未登录 401', async () => {
  const a = await register('aaa')
  const b = await register('bbb')
  mediaFile(`${a.userId}/w1/x.svg`)
  assert.equal((await fetch(`${base}/media/${a.userId}/w1/x.svg`, { headers: { cookie: b.cookie } })).status, 404)
  assert.equal((await fetch(`${base}/media/${a.userId}/w1/x.svg`)).status, 401)
})

test('海报目录按第二段隔离;admin 可读全部;占位与内置角色参考图登录即可读', async () => {
  const a = await register('ccc')
  const b = await register('ddd')
  mediaFile(`posters/${a.userId}/p1.svg`)
  assert.equal((await fetch(`${base}/media/posters/${a.userId}/p1.svg`, { headers: { cookie: a.cookie } })).status, 200)
  assert.equal((await fetch(`${base}/media/posters/${a.userId}/p1.svg`, { headers: { cookie: b.cookie } })).status, 404)

  const admin = await login('ken', '123456')
  assert.equal((await fetch(`${base}/media/posters/${a.userId}/p1.svg`, { headers: { cookie: admin } })).status, 200, 'admin 可读任意素材')

  mediaFile('placeholders/neutral-character.svg')
  assert.equal((await fetch(`${base}/media/placeholders/neutral-character.svg`, { headers: { cookie: b.cookie } })).status, 200)

  /* poster.mjs copies reviewed default/legacy references here before a
     MiniMax subject-reference call.  They are shared assets, not owned by
     the first path segment, so normal learners must be able to load them. */
  mediaFile('builtins/characters/avatar-default-pangda-20260918-transparent.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  assert.equal((await fetch(`${base}/media/builtins/characters/avatar-default-pangda-20260918-transparent.png`, { headers: { cookie: b.cookie } })).status, 200)
})

test('路径穿越/非法扩展/过短路径一律 404', async () => {
  const { cookie, userId } = await register('eee')
  mediaFile(`${userId}/w1/ok.svg`)
  assert.equal((await fetch(`${base}/media/${userId}/w1/../../secret.svg`, { headers: { cookie } })).status, 404)
  assert.equal((await fetch(`${base}/media/${userId}/w1/ok.svg%3fx`, { headers: { cookie } })).status, 404, '扩展名伪造拒绝')
  writeFileSync(join(dir, userId, 'w1', 'evil.txt'), 'x')
  assert.equal((await fetch(`${base}/media/${userId}/w1/evil.txt`, { headers: { cookie } })).status, 404, '非白名单扩展拒绝')
})

test('上传使用注入的 mediaDir,PDF 可按 application/pdf 读取且不跟随目录内 symlink', async () => {
  const { cookie, userId } = await register('pdfuser')
  const injectedDir = mkdtempSync(join(tmpdir(), 'tingxian-media-injected-'))
  try {
    await new Promise((resolve) => server.close(resolve))
    server = http.createServer(createApp({ db, mediaDir: injectedDir }))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`

    const pdf = Buffer.from('%PDF-1.4\n/Type /Pages /Count 2\n%%EOF')
    const upload = await fetch(`${base}/api/v1/media`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'pdf-media-1' },
      body: JSON.stringify({ fileName: '练习.pdf', mimeType: 'application/pdf', base64: pdf.toString('base64') }),
    })
    assert.equal(upload.status, 201)
    const payload = await upload.json()
    assert.equal(payload.media.kind, 'pdf')
    assert.equal(payload.media.pageCount, 2)
    assert.ok(payload.media.path.startsWith(`/media/${userId}/`))
    const served = await fetch(`${base}${payload.media.path}`, { headers: { cookie } })
    assert.equal(served.status, 200)
    assert.equal(served.headers.get('content-type'), 'application/pdf')
    assert.ok((await served.arrayBuffer()).byteLength > 0)
    assert.equal(existsSync(join(dir, payload.media.path.slice('/media/'.length))), false, '不能误写 env 媒体目录')

    const video = Buffer.from('\u0000\u0000\u0000\u0018ftypisom')
    const videoUpload = await fetch(`${base}/api/v1/videos/upload`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'video-media-1' },
      body: JSON.stringify({ fileName: '练习.mp4', mimeType: 'video/mp4', base64: video.toString('base64') }),
    })
    assert.equal(videoUpload.status, 201)
    const videoPayload = await videoUpload.json()
    const videoServed = await fetch(`${base}${videoPayload.media.path}`, { headers: { cookie } })
    assert.equal(videoServed.status, 200)
    assert.equal(videoServed.headers.get('content-type'), 'video/mp4')
    assert.equal(existsSync(join(dir, videoPayload.media.path.slice('/media/'.length))), false)

    const outside = mkdtempSync(join(tmpdir(), 'tingxian-media-outside-'))
    try {
      const secret = join(outside, 'secret.svg')
      writeFileSync(secret, '<svg/>')
      const link = join(injectedDir, userId, 'w1', 'linked.svg')
      mkdirSync(join(link, '..'), { recursive: true })
      symlinkSync(secret, link)
      assert.equal((await fetch(`${base}/media/${userId}/w1/linked.svg`, { headers: { cookie } })).status, 404)
      symlinkSync(outside, join(injectedDir, userId, 'linked-dir'))
      assert.equal((await fetch(`${base}/media/${userId}/linked-dir/secret.svg`, { headers: { cookie } })).status, 404)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  } finally {
    rmSync(injectedDir, { recursive: true, force: true })
  }
})

test('配置的媒体根目录可用部署 symlink,但内部 symlink 不能跨账号读取', async () => {
  const owner = await register('linkowner')
  const other = await register('linkother')
  mediaFile(`${other.userId}/private.svg`)
  mkdirSync(join(dir, owner.userId), { recursive: true })
  symlinkSync(join(dir, other.userId), join(dir, owner.userId, 'other'))
  assert.equal((await fetch(`${base}/media/${owner.userId}/other/private.svg`, { headers: { cookie: owner.cookie } })).status, 404)

  const deployment = mkdtempSync(join(tmpdir(), 'tingxian-media-deployment-'))
  try {
    const rootLink = join(deployment, 'media')
    symlinkSync(dir, rootLink)
    await new Promise((resolve) => server.close(resolve))
    server = http.createServer(createApp({ db, mediaDir: rootLink }))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`
    assert.equal((await fetch(`${base}/media/${other.userId}/private.svg`, { headers: { cookie: other.cookie } })).status, 200)
  } finally {
    rmSync(deployment, { recursive: true, force: true })
  }
})

test('上传拒绝 symlink 用户目录,不写入外部目录或返回成功', async () => {
  const { cookie, userId } = await register('linkupload')
  const outside = mkdtempSync(join(tmpdir(), 'tingxian-media-upload-outside-'))
  try {
    symlinkSync(outside, join(dir, userId))
    for (const [endpoint, mimeType, fileName, bytes] of [
      ['/api/v1/media', 'application/pdf', '练习.pdf', Buffer.from('%PDF-1.4\n%%EOF')],
      ['/api/v1/videos/upload', 'video/mp4', '练习.mp4', Buffer.from('\u0000\u0000\u0000\u0018ftypisom')],
    ]) {
      const response = await fetch(`${base}${endpoint}`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', 'idempotency-key': `link-${mimeType}` },
        body: JSON.stringify({ fileName, mimeType, base64: bytes.toString('base64') }),
      })
      assert.equal(response.status, 400, '不可把穿出媒体目录的上传报告为成功')
      assert.deepEqual(readdirSync(outside), [], '不在链接目标创建子目录或文件')
    }
  } finally {
    rmSync(outside, { recursive: true, force: true })
  }
})

test('畸形 URL 编码作为不存在媒体处理,不报服务器错误', async () => {
  const { cookie, userId } = await register('badurl')
  const res = await fetch(`${base}/media/${userId}/bad%zz.png`, { headers: { cookie } })
  assert.equal(res.status, 404)
})

test('教师示范视频:绑定学员/教师本人/admin 可读,其余 404 防枚举;撤回关系即失效', async () => {
  const teacher = await login('laoshi', 'laoshi')
  const teacherId = db.prepare('SELECT id FROM users WHERE username = ?').get('laoshi').id
  const student = await register('xue')
  const stranger = await register('mosheng')
  mediaFile(`reference-videos/${teacherId}/demo.mp4`, 'fake-mp4-bytes')

  // 无师生关系:404(不暴露存在性)
  assert.equal((await fetch(`${base}/media/reference-videos/${teacherId}/demo.mp4`, { headers: { cookie: student.cookie } })).status, 404)

  // 生效师生关系后可读
  db.prepare("INSERT INTO teacher_students(teacher_id, student_id, status, assigned_at) VALUES(?, ?, 'active', ?)")
    .run(teacherId, student.userId, new Date().toISOString())
  const ok = await fetch(`${base}/media/reference-videos/${teacherId}/demo.mp4`, { headers: { cookie: student.cookie } })
  assert.equal(ok.status, 200)
  assert.match(ok.headers.get('content-type'), /video\/mp4/)
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff')

  // 教师本人与 admin 可读;无关登录用户仍 404
  assert.equal((await fetch(`${base}/media/reference-videos/${teacherId}/demo.mp4`, { headers: { cookie: teacher } })).status, 200)
  const admin = await login('ken', '123456')
  assert.equal((await fetch(`${base}/media/reference-videos/${teacherId}/demo.mp4`, { headers: { cookie: admin } })).status, 200)
  assert.equal((await fetch(`${base}/media/reference-videos/${teacherId}/demo.mp4`, { headers: { cookie: stranger.cookie } })).status, 404)

  // 关系撤回后立即失效
  db.prepare('UPDATE teacher_students SET revoked_at = ? WHERE teacher_id = ? AND student_id = ?')
    .run(new Date().toISOString(), teacherId, student.userId)
  assert.equal((await fetch(`${base}/media/reference-videos/${teacherId}/demo.mp4`, { headers: { cookie: student.cookie } })).status, 404)
})
