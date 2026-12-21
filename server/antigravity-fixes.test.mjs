import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { test } from 'node:test'
import { createApp } from './app.mjs'
import { createSession, hashPassword } from './auth.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { grantChestSpirit } from './chests.mjs'
import { getSpiritCatalog, SPIRIT_DUPLICATE_POINTS } from './spirit-catalog.mjs'

async function fixture(context) {
  process.env.TINGXIAN_CONFIG_SECRET ??= 'test-only-antigravity-secret-at-least-32-characters'
  const db = openDatabase(':memory:')
  const at = nowIso()
  const hash = hashPassword('secret123')
  const cookies = {}
  for (const [id, role] of [['student', 'learner'], ['other', 'learner'], ['teacher', 'teacher'], ['teacher2', 'teacher'], ['admin', 'admin']]) {
    db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?,?)').run(id,id,hash,id,role,'active',at,at)
    db.prepare('INSERT INTO user_roles VALUES(?,?)').run(id,role)
    if (role === 'learner') db.prepare('INSERT INTO learner_profiles(user_id,daily_goal_minutes,timezone,created_at,updated_at) VALUES(?,?,?,?,?)').run(id,30,'Asia/Shanghai',at,at)
    cookies[id] = `tingxian_sid=${createSession(db,id)}`
  }
  db.prepare('INSERT INTO teacher_students VALUES(?,?,?,?,?)').run('teacher','student','active',at,null)
  db.prepare('INSERT INTO teacher_students VALUES(?,?,?,?,?)').run('teacher2','other','active',at,null)
  const server = http.createServer(createApp({ db }))
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  context.after(async () => { await new Promise(resolve => server.close(resolve)); db.close() })
  const request = async (pathname, user = 'student', body, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${pathname}`, {
      method: body === undefined ? 'GET' : 'POST', headers: { cookie: cookies[user] ?? '', 'content-type':'application/json', ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    return { status: response.status, body: await response.json() }
  }
  const points = (amount = 200) => db.prepare('INSERT INTO point_ledger(id,user_id,type,amount,reference_id,created_at) VALUES(?,?,?,?,?,?)').run(crypto.randomUUID(),'student','test',amount,crypto.randomUUID(),at)
  return { db, request, points, at }
}

test('X-Real-IP defeats forged forwarding chains and expected-user guards password changes', async (context) => {
  const { request } = await fixture(context)
  for (let attempt = 0; attempt < 6; attempt++) {
    const result = await request('/api/v1/auth/login',null,{ username:'student',password:'wrong' },{'x-real-ip':'203.0.113.51','x-forwarded-for':`198.51.100.${attempt}`})
    assert.equal(result.status,attempt < 4 ? 401 : 429)
  }
  assert.equal((await request('/api/v1/auth/change-password','student',{ oldPassword:'secret123',newPassword:'changed123' },{'x-tingxian-expected-user':'other'})).status,401)
})

test('capabilities expose actual configured values and all 200 portrait paths exist', async (context) => {
  const { request } = await fixture(context)
  const { body } = await request('/api/v1/capabilities')
  assert.equal(typeof body.selfRegistrationEnabled,'boolean')
  assert.equal(body.maxVideoUploadBytes,body.media.uploadMaxBytes)
  assert.equal(body.maxAiReviewBytes,body.media.reviewMaxBytes)
  assert.equal(typeof body.defaultDailyGoalMinutes,'number')
  for (const card of getSpiritCatalog().cards) {
    assert.match(card.portrait,/^\/assets\/spirit-portrait-\d{3}-.+\.webp$/)
    assert.ok(fs.existsSync(new URL(`../public${card.portrait}`,import.meta.url)))
  }
})

test('reference video listing cannot leak across classes', async (context) => {
  const { db, request, at } = await fixture(context)
  for (const teacher of ['teacher','teacher2']) db.prepare('INSERT INTO reference_videos VALUES(?,?,?,?,?,?)').run(teacher,teacher,'rhythm','demo',`/media/reference-videos/${teacher}/demo.mp4`,at)
  const result = await request('/api/v1/reference-videos')
  assert.equal(result.status,200)
  assert.deepEqual(result.body.referenceVideos.map(row => row.id),['teacher'])
})

test('messages send both ways without idempotency headers and mark incoming messages read', async (context) => {
  const { request } = await fixture(context)
  assert.equal((await request('/api/v1/messages','student',{ content:'老师好' })).status,201)
  let result = await request('/api/v1/messages?studentId=student','teacher')
  assert.equal(result.status,200)
  assert.equal(result.body.unreadCount,1)
  assert.equal((await request('/api/v1/messages/read','teacher',{ studentId:'student' })).body.unreadCount,0)
  assert.equal((await request('/api/v1/messages','teacher',{ studentId:'student',content:'继续加油',refType:'praise' })).status,201)
  result = await request('/api/v1/messages')
  assert.equal(result.body.messages.length,2)
  assert.equal(result.body.unreadCount,1)
  assert.equal((await request('/api/v1/messages/read','student',{})).body.unreadCount,0)
  assert.equal((await request('/api/v1/messages')).body.unreadCount,0)
  assert.equal((await request('/api/v1/messages','student',{ teacherId:'teacher2',content:'no' })).status,403)
})

test('chest spirit grant is real, deterministic duplicate compensation and replay safe', async (context) => {
  const { db } = await fixture(context)
  const first = grantChestSpirit(db,'student','2026-11-01',() => 0)
  assert.equal(first.isNew,true)
  assert.equal(first.ownedCount,1)
  const duplicate = grantChestSpirit(db,'student','2026-11-02',() => 0)
  assert.equal(duplicate.isNew,false)
  assert.equal(duplicate.duplicatePoints,SPIRIT_DUPLICATE_POINTS[first.card.rarity])
  grantChestSpirit(db,'student','2026-11-02',() => { throw new Error('must not roll') })
  assert.equal(db.prepare("SELECT SUM(amount) AS n FROM point_ledger WHERE type='collection-duplicate'").get().n,duplicate.duplicatePoints)
})

test('v1 and v2 chest claims share one entitlement and cannot award twice', async (context) => {
  const { db, request, at } = await fixture(context)
  for (const [index,date] of ['2026-11-01','2026-11-02'].entries()) {
    db.prepare('INSERT INTO checkins(id,user_id,date,source,minutes,created_at) VALUES(?,?,?,?,?,?)').run(crypto.randomUUID(),'student',date,'test',30,at)
    db.prepare('INSERT INTO chest_entitlements VALUES(?,?,?,?,?,?,?)').run(crypto.randomUUID(),'student',date,'earned',null,at,null)
    const routes = index ? ['/api/v2/chests/claim','/api/v1/chests/claim'] : ['/api/v1/chests/claim','/api/v2/chests/claim']
    const first = await request(routes[0],'student',{ date },{'idempotency-key':crypto.randomUUID()})
    assert.equal(first.status,201,JSON.stringify(first.body))
    assert.ok(first.body.spiritDrop)
    const before = db.prepare('SELECT SUM(amount) AS n FROM point_ledger').get().n
    const second = await request(routes[1],'student',{ date },{'idempotency-key':crypto.randomUUID()})
    assert.equal(second.status,200,JSON.stringify(second.body))
    assert.equal(db.prepare('SELECT SUM(amount) AS n FROM point_ledger').get().n,before)
  }
})

test('a v2 reveal followed by v1 open cannot grant a second reward or card', async (context) => {
  const { db, request, at } = await fixture(context)
  const date = '2026-11-03'
  db.prepare('INSERT INTO chest_entitlements VALUES(?,?,?,?,?,?,?)').run('interleave','student',date,'earned',null,at,null)
  const post = (route) => request(route,'student',{ date },{'idempotency-key':crypto.randomUUID()})
  assert.equal((await post('/api/v1/chests/v2/daily/reveal')).status,201)
  assert.equal((await post('/api/v1/chests/daily/open')).status,201)
  const balance = db.prepare('SELECT SUM(amount) AS n FROM point_ledger').get().n
  const cards = db.prepare('SELECT COUNT(*) AS n FROM collection_cards').get().n
  assert.equal((await post('/api/v2/chests/claim')).status,200)
  assert.equal(db.prepare('SELECT SUM(amount) AS n FROM point_ledger').get().n,balance)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM collection_cards').get().n,cards)
})

test('adventure advances, rewards once, stores stages and hashes parent PIN; cancellation refunds once', async (context) => {
  const { db, request, points, at } = await fixture(context)
  points()
  const url = '/api/v1/learner/adventure-state'
  assert.equal((await request(url)).body.activeStageId,'bedroom')
  assert.equal((await request(url,'student',{ action:'advance' })).body.state.pointsBalance,180)
  assert.equal(db.prepare("SELECT reason FROM point_ledger WHERE type='adventure_advance'").get().reason,'adventure_advance')
  assert.equal((await request(url,'student',{ action:'claim_milestone',milestone:1 })).body.state.pointsBalance,225)
  assert.equal((await request(url,'student',{ action:'claim_milestone',milestone:1 })).status,409)
  assert.equal((await request(url,'student',{ action:'set_stage',activeStageId:'concert' })).body.state.activeStageId,'concert')
  assert.equal((await request(url,'student',{ action:'unlock_avatar',avatarId:'fox',cost:25 })).body.state.pointsBalance,200)
  assert.equal((await request(url,'student',{ action:'set_parent_pin',pin:'1234' })).body.state.parentPinSet,true)
  assert.equal((await request(url,'student',{ action:'verify_parent_pin',pin:'1234' })).body.verified,true)
  assert.notEqual(db.prepare('SELECT parent_pin_hash FROM learner_adventure_state').get().parent_pin_hash,'1234')
  db.prepare('INSERT INTO family_redemptions VALUES(?,?,?,?,?,?,?,?)').run('ticket','student','gift','奖券',50,'pending',at,null)
  assert.equal((await request('/api/v1/family-redemptions/ticket/fulfill','student',{}, {'idempotency-key':'fulfill-missing'})).status,403)
  const result = await request('/api/v1/rewards/redemptions/ticket/cancel','student',{})
  assert.equal(result.status,200,JSON.stringify(result.body))
  assert.equal(result.body.refundedPoints,50)
  assert.equal(result.body.pointsBalance,250)
  assert.equal((await request('/api/v1/rewards/redemptions/ticket/cancel','student',{})).status,409)
  assert.equal((await request('/api/v1/family-redemptions/ticket/fulfill','student',{pin:'1234'}, {'idempotency-key':'cancelled-fulfill'})).status,409)
  db.prepare('INSERT INTO family_redemptions VALUES(?,?,?,?,?,?,?,?)').run('staff-ticket','student','gift','奖券',50,'pending',at,null)
  assert.equal((await request('/api/v1/family-redemptions/staff-ticket/fulfill','teacher',{}, {'idempotency-key':'staff-fulfill'})).status,200)
})

test('adventure rejects insufficient balances and replays a keyed advance without another debit', async (context) => {
  const { request, points } = await fixture(context)
  const route = '/api/v1/learner/adventure-state'
  assert.equal((await request(route,'student',{action:'advance'})).status,409)
  points(40)
  const body = {action:'advance'}
  const headers = {'idempotency-key':'advance-once'}
  const first = await request(route,'student',body,headers)
  assert.equal(first.body.state.step,1)
  assert.deepEqual(await request(route,'student',body,headers),first)
  assert.equal((await request(route)).body.pointsBalance,20)
  assert.equal((await request(route,'student',{action:'claim_milestone',milestone:2})).status,409)
  assert.equal((await request(route,'student',{action:'unlock_avatar',avatarId:'fox',cost:-1})).status,400)
})
