import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { normalizePracticeActivity } from './practice-activity.mjs'

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'practice-v2-'))
  const old = process.env.TINGXIAN_DATA_DIR
  process.env.TINGXIAN_DATA_DIR = directory
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  async function register(username) {
    const res = await fetch(`${base}/api/v1/auth/register`, { method: 'POST', headers: {'content-type':'application/json'},body:JSON.stringify({username,password:'secret66',displayName:username}) })
    assert.equal(res.status,201)
    return {cookie:res.headers.get('set-cookie').split(';')[0],id:db.prepare('SELECT id FROM users WHERE username=?').get(username).id}
  }
  async function call(user,method,path,body,key) {
    const res=await fetch(base+'/api/v1'+path,{method,headers:{'content-type':'application/json',cookie:user?.cookie??'',...(key?{'idempotency-key':key}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})})
    return {status:res.status,body:await res.json()}
  }
  return {db,register,call,async close(){await new Promise(resolve=>server.close(resolve));db.close();if(old===undefined)delete process.env.TINGXIAN_DATA_DIR;else process.env.TINGXIAN_DATA_DIR=old;rmSync(directory,{recursive:true,force:true})}}
}

function payload(id, completedAt='2026-10-18T17:00:00.000Z') {
  const endedMs=Date.parse(completedAt),startedAt=new Date(endedMs-60_000).toISOString()
  return {contractVersion:2,completionId:id,completionTimeSource:'original',seconds:60,startedAt,endedAt:completedAt,source:'timer',activity:{version:1,status:'complete',segments:[{startedAt,endedAt:completedAt}]}}
}

test('activity validates exact observed evidence, bounds, overlaps and pause envelopes without inventing legacy evidence',()=>{
 const end=Date.parse('2026-10-18T17:00:00Z')
 const base=payload('base').activity
 assert.equal(normalizePracticeActivity(base,60,end,end).status,'complete')
 assert.equal(normalizePracticeActivity({...base,status:'partial',segments:[{startedAt:'2026-10-18T16:59:30Z',endedAt:'2026-10-18T17:00:00Z'}]},60,end,end).status,'partial')
 for(const activity of [
  {...base,segments:[{startedAt:'2026-10-18T16:59:00',endedAt:'2026-10-18T17:00:00Z'}]},
  {...base,segments:[{startedAt:'2026-02-30T16:59:00Z',endedAt:'2026-10-18T17:00:00Z'}]},
  {...base,segments:[base.segments[0],base.segments[0]]},
  {...base,status:'unavailable'},
  {...base,segments:[{startedAt:'2026-10-18T16:59:30Z',endedAt:'2026-10-18T17:00:00Z'}]},
  {...base,segments:Array(2049).fill(base.segments[0])},
  {...base,extra:'x'.repeat(256*1024)},
 ]) assert.ok(normalizePracticeActivity(activity,60,end,end).error)
 assert.equal(normalizePracticeActivity(base,60,end,end-1).code,'PRACTICE_COMPLETION_IN_FUTURE')
 const paused={version:1,status:'complete',segments:[{startedAt:'2026-10-16T16:59:00Z',endedAt:'2026-10-16T16:59:30Z'},{startedAt:'2026-10-18T16:59:30Z',endedAt:'2026-10-18T17:00:00Z'}]}
 assert.equal(normalizePracticeActivity(paused,60,end,end).status,'complete')
})

test('v2 freezes profile reward day, canonical refs and activity; links multiple completions with one economic reward',async(t)=>{
 const f=await fixture()
 try{
  const u=await f.register('v2-reward')
  f.db.prepare("UPDATE learner_profiles SET timezone='UTC' WHERE user_id=?").run(u.id)
  t.mock.method(Date,'now',()=>Date.parse('2026-10-18T18:00:00Z'))
  const a=await f.call(u,'POST','/practice-sessions',{...payload('event-a'),timezone:'Pacific/Kiritimati'},'timer-v2:event-a')
  assert.equal(a.status,201,JSON.stringify(a.body));assert.equal(a.body.rewardDate,'2026-10-18');assert.equal(a.body.cardDate,'2026-10-19');assert.equal(a.body.rewardTimezone,'UTC')
  assert.equal(a.body.activityStatus,'complete');assert.equal(a.body.sessionIds.length,1)
  const b=await f.call(u,'POST','/practice-sessions',payload('event-b','2026-10-18T10:00:00Z'),'timer-v2:event-b')
  assert.equal(b.status,201)
  const checkA=await f.call(u,'POST','/checkins',{contractVersion:2,completionId:'event-a',minutes:1},'checkin-v2:event-a')
  assert.equal(checkA.status,201,JSON.stringify(checkA.body));assert.equal(checkA.body.rewardDate,'2026-10-18');assert.equal(checkA.body.cardDate,'2026-10-19');assert.equal(checkA.body.points,20)
  const checkB=await f.call(u,'POST','/checkins',{contractVersion:2,completionId:'event-b',minutes:1},'checkin-v2:event-b')
  assert.equal(checkB.status,200);assert.deepEqual(checkB.body.awarded,[]);assert.equal(checkB.body.checkin.id,checkA.body.checkin.id)
  assert.equal(f.db.prepare('SELECT count(*) n FROM checkins').get().n,1)
  assert.equal(f.db.prepare('SELECT count(*) n FROM checkin_practice_completions').get().n,2)
  assert.equal(f.db.prepare('SELECT count(*) n FROM chest_entitlements').get().n,1)
  f.db.prepare("UPDATE learner_profiles SET timezone='America/Los_Angeles' WHERE user_id=?").run(u.id)
  const alias=await f.call(u,'POST','/practice-sessions',{...payload('event-alias'),timezone:'Pacific/Kiritimati'},'timer-v2:event-alias')
  assert.equal(alias.status,201);assert.equal(alias.body.canonicalCompletionId,a.body.canonicalCompletionId);assert.equal(alias.body.rewardTimezone,'UTC')
  assert.equal(f.db.prepare('SELECT sum(seconds) n FROM practice_sessions').get().n,120)
  const conflict=await f.call(u,'POST','/practice-sessions',{...payload('event-a'),activity:{version:1,status:'partial',segments:[]}},'timer-v2:changed-evidence')
  assert.equal(conflict.status,409)
  const downgrade=payload('event-a');delete downgrade.contractVersion;delete downgrade.activity
  assert.equal((await f.call(u,'POST','/practice-sessions',downgrade,'timer:cannot-downgrade')).status,409)
  const replay=await f.call(u,'POST','/checkins',{contractVersion:2,completionId:'event-a',minutes:1},'checkin-v2:event-a')
  assert.deepEqual(replay,checkA)
 }finally{await f.close()}
})

test('out-of-order and future frozen reward pending are not cached, same key can later settle, strangers cannot bind',async(t)=>{
 const f=await fixture()
 try{
  const u=await f.register('v2-pending'),other=await f.register('v2-stranger')
  t.mock.method(Date,'now',()=>Date.parse('2026-10-18T17:10:00Z'))
  const check={contractVersion:2,completionId:'late-event',minutes:1}
  const missing=await f.call(u,'POST','/checkins',check,'checkin-v2:late')
  assert.equal(missing.status,409);assert.equal(missing.body.code,'PRACTICE_COMPLETION_PENDING')
  assert.equal(f.db.prepare('SELECT count(*) n FROM sync_mutations WHERE user_id=? AND client_mutation_id=?').get(u.id,'checkin-v2:late').n,0)
  f.db.prepare("UPDATE learner_profiles SET timezone='Asia/Shanghai' WHERE user_id=?").run(u.id)
  assert.equal((await f.call(u,'POST','/practice-sessions',payload('late-event'),'timer-v2:late')).status,201)
  f.db.prepare("UPDATE learner_profiles SET timezone='UTC' WHERE user_id=?").run(u.id)
  const future=await f.call(u,'POST','/checkins',check,'checkin-v2:late')
  assert.equal(future.body.code,'REWARD_DATE_NOT_OPEN');assert.equal(future.body.retryable,true)
  assert.equal(f.db.prepare('SELECT count(*) n FROM sync_mutations WHERE user_id=? AND client_mutation_id=?').get(u.id,'checkin-v2:late').n,0)
  const foreign=await f.call(other,'POST','/checkins',check,'checkin-v2:foreign')
  assert.equal(foreign.body.code,'PRACTICE_COMPLETION_PENDING')
  t.mock.method(Date,'now',()=>Date.parse('2026-10-19T01:00:00Z'))
  const settled=await f.call(u,'POST','/checkins',check,'checkin-v2:late')
  assert.equal(settled.status,201);assert.equal(settled.body.points,20)
  f.db.prepare("UPDATE learner_profiles SET timezone='Pacific/Honolulu' WHERE user_id=?").run(u.id)
  const replay=await f.call(u,'POST','/checkins',check,'checkin-v2:late')
  assert.deepEqual(replay,settled)
  assert.equal((await f.call(u,'POST','/checkins',{...check,minutes:2},'checkin-v2:late')).status,409)
 }finally{await f.close()}
})

test('event windows include late pause segments, stable pages, only own refs, and explicit offset bounds',async(t)=>{
 const f=await fixture()
 try{
  const u=await f.register('v2-window'),other=await f.register('v2-window-other')
  t.mock.method(Date,'now',()=>Date.parse('2026-10-19T10:00:00Z'))
  const paused=payload('paused')
  paused.activity.segments=[{startedAt:'2026-10-16T16:59:00Z',endedAt:'2026-10-16T16:59:30Z'},{startedAt:'2026-10-18T16:59:30Z',endedAt:'2026-10-18T17:00:00Z'}]
  const a=await f.call(u,'POST','/practice-sessions',paused,'timer-v2:paused');assert.equal(a.status,201)
  assert.equal((await f.call(u,'POST','/practice-sessions',payload('second','2026-10-18T17:01:00Z'),'timer-v2:second')).status,201)
  assert.equal((await f.call(other,'POST','/practice-sessions',payload('other','2026-10-18T17:02:00Z'),'timer-v2:other')).status,201)
  const query='/practice-completions?from=2026-10-18T16%3A00%3A00Z&to=2026-10-18T18%3A00%3A00Z&limit=1'
  const page=await f.call(u,'GET',query);assert.equal(page.status,200,JSON.stringify(page.body));assert.equal(page.body.hasMore,true)
  assert.equal((await f.call(u,'POST','/practice-sessions',payload('after-first-page','2026-10-18T17:03:00Z'),'timer-v2:after-page')).status,201)
  const gap=await f.call(u,'GET','/practice-completions?from=2026-10-17T16:00:00Z&to=2026-10-17T18:00:00Z')
  assert.equal(gap.body.completions.length,0,'a pause gap does not invent activity')
  const items=[...page.body.completions]
  const next=await f.call(u,'GET',query+'&cursor='+encodeURIComponent(page.body.nextCursor));assert.equal(next.status,200);items.push(...next.body.completions)
  assert.equal(items.length,2);assert.ok(items.some(x=>x.canonicalCompletionId===a.body.canonicalCompletionId));assert.equal(new Set(items.map(x=>x.id)).size,2)
  assert.ok(items.every(x=>!x.refs.includes('after-first-page')),'new event after the first page waits for next complete refresh')
  assert.ok(items.every(x=>!x.refs.includes('other')))
  assert.equal((await f.call(other,'GET',query+'&cursor='+encodeURIComponent(page.body.nextCursor))).status,400)
  assert.equal((await f.call(u,'GET','/practice-completions?from=2026-10-18T16:00:00&to=2026-10-18T18:00:00Z')).status,400)
  assert.equal((await f.call(null,'GET',query)).status,401)
 }finally{await f.close()}
})

test('v2 can link an existing v1 economic checkin without changing its reference or awarding twice',async(t)=>{
 const f=await fixture()
 try{
  const u=await f.register('v2-existing-economic')
  t.mock.method(Date,'now',()=>Date.parse('2026-10-18T18:00:00Z'))
  f.db.prepare("UPDATE learner_profiles SET timezone='UTC' WHERE user_id=?").run(u.id)
  const old=await f.call(u,'POST','/checkins',{date:'2026-10-18',source:'manual',minutes:0},'checkin:2026-10-18')
  assert.equal(old.status,201)
  const before=f.db.prepare('SELECT * FROM checkins WHERE user_id=?').get(u.id)
  assert.equal((await f.call(u,'POST','/practice-sessions',payload('v2-after-old'),'timer-v2:after-old')).status,201)
  const linked=await f.call(u,'POST','/checkins',{contractVersion:2,completionId:'v2-after-old',minutes:1},'checkin-v2:after-old')
  assert.equal(linked.status,200);assert.deepEqual(linked.body.awarded,[]);assert.equal(linked.body.points,20)
  assert.deepEqual(f.db.prepare('SELECT * FROM checkins WHERE user_id=?').get(u.id),before)
  assert.equal(f.db.prepare('SELECT count(*) n FROM checkin_practice_completions WHERE user_id=?').get(u.id).n,1)
 }finally{await f.close()}
})

test('v1 fixed request replay stays byte-identical and cannot be upgraded to observed v2',async(t)=>{
 const f=await fixture()
 try{
  const u=await f.register('v1-fixed-body')
  t.mock.method(Date,'now',()=>Date.parse('2026-10-19T10:00:00Z'))
  const old=payload('old-event');delete old.contractVersion;delete old.activity
  const first=await f.call(u,'POST','/practice-sessions',old,'timer:old-event')
  assert.equal(first.status,201)
  const before=f.db.prepare('SELECT result_json FROM sync_mutations WHERE user_id=? AND client_mutation_id=?').get(u.id,'timer:old-event').result_json
  const next=await f.call(u,'POST','/practice-sessions',old,'timer:old-event')
  assert.deepEqual(next,first)
  assert.equal(f.db.prepare('SELECT result_json FROM sync_mutations WHERE user_id=? AND client_mutation_id=?').get(u.id,'timer:old-event').result_json,before)
  const upgrade=await f.call(u,'POST','/practice-sessions',payload('old-event'),'timer-v2:old-event')
  assert.equal(upgrade.status,409)
  const legacy=f.db.prepare('SELECT contract_version,activity_status,reward_date FROM practice_completions').get()
  assert.deepEqual({...legacy},{contract_version:1,activity_status:'unavailable',reward_date:null})
 }finally{await f.close()}
})

test('incremental migration leaves old completion v1/unavailable and preserves old request bytes',()=>{
 const directory=mkdtempSync(join(tmpdir(),'practice-v2-migration-')),path=join(directory,'old.db')
 const raw=new DatabaseSync(path)
 raw.exec(`CREATE TABLE practice_completions(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,started_at TEXT NOT NULL,completed_at TEXT NOT NULL,seconds INTEGER NOT NULL,source TEXT NOT NULL,practice_timezone TEXT NOT NULL,card_timezone TEXT NOT NULL,card_date TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(user_id,started_at,completed_at));
 INSERT INTO practice_completions VALUES('legacy','u','2026-10-01T00:00:00.000Z','2026-10-01T00:01:00.000Z',60,'timer','UTC','Asia/Shanghai','2026-10-01','2026-10-01T00:01:00.000Z');`)
 raw.close()
 try{const db=openDatabase(path);try{const row=db.prepare('SELECT * FROM practice_completions').get();assert.equal(row.contract_version,1);assert.equal(row.activity_status,'unavailable');assert.equal(row.activity_segments_json,'[]');assert.equal(row.reward_date,null);assert.equal(row.seconds,60)}finally{db.close()}}finally{rmSync(directory,{recursive:true,force:true})}
})
