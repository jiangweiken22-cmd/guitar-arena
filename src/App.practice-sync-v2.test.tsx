import React from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, getAllRecords, getRecord } from './lib/db'
import * as db from './lib/db'
import { flushOutbox, listOutboxEntries } from './lib/api/outbox'
import { requestProgressResync, resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer, localDateInZone, type MockApiCall } from './test/mockPracticeServer'
import { mockApiFetch, setMockAuthUser } from './test/mockAuth'
import { seedCurrentScoreForTest } from './test/seedScore'
import type { PracticeActivitySnapshot, ServerPracticeCompletion } from './lib/api/practice'
import i18n from './i18n'

const SCORE_KEY = 'test-score-key'
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {status,headers:{'content-type':'application/json'}})
type Progress = {id:string;points:number;checkIns:Array<{date:string}>}

/** Local fixture adds only the v2 HTTP contract; legacy shared mocks stay unchanged. */
function v2Server() {
  const base=createMockPracticeServer({timezone:'UTC'})
  const completions=new Map<string,ServerPracticeCompletion>()
  const associations=new Map<string,string>()
  const writes:MockApiCall[]=[]
  const responses=new Map<string,{body:unknown;status:number}>()
  let offlineWrites=false
  const handler=(path:string,method:string,body:Record<string,unknown>,init?:RequestInit):Response|undefined=>{
    const url=new URL(path,'https://test.invalid')
    const key=(init?.headers as Record<string,string>|undefined)?.['idempotency-key']??null
    if(method==='POST'&&['/api/v1/practice-sessions','/api/v1/checkins'].includes(url.pathname)){
      writes.push({path:url.pathname,method,body,idempotencyKey:key})
      if(offlineWrites)throw new TypeError('offline write')
      if(key&&responses.has(key)){const prior=responses.get(key)!;return json(prior.body,prior.status)}
    }
    if(url.pathname==='/api/v1/practice-completions'&&method==='GET'){
      const from=url.searchParams.get('from')!,to=url.searchParams.get('to')!
      return json({completions:[...completions.values()].filter(c=>c.activity.segments.some(s=>s.startedAt<to&&s.endedAt>from)),window:{from,to},hasMore:false,nextCursor:null})
    }
    if(url.pathname==='/api/v1/practice-sessions'&&method==='POST'&&body.contractVersion===2){
      const eventId=String(body.completionId),endedAt=String(body.endedAt)
      const completion:ServerPracticeCompletion={canonicalCompletionId:`canonical:${eventId}`,contractVersion:2,refs:[eventId,`timer-v2:${eventId}`],
        sessionIds:[`accounting:${eventId}`],startedAt:String(body.startedAt),completedAt:endedAt,seconds:Number(body.seconds),
        rewardDate:localDateInZone('UTC',Date.parse(endedAt)),rewardTimezone:'UTC',cardDate:localDateInZone('Asia/Shanghai',Date.parse(endedAt)),cardTimezone:'Asia/Shanghai',
        activity:body.activity as PracticeActivitySnapshot,activityStatus:(body.activity as PracticeActivitySnapshot).status}
      completions.set(eventId,completion)
      const legacy=base.handler(path,method,body,init)!
      const result={...completion,eventId,completionId:eventId,sessions:base.state.sessions.filter(s=>s.startedAt===body.startedAt),timezone:'UTC',dailyKnowledgeCardQualification:{status:'pending',date:completion.cardDate,code:'DAILY_CARD_CHECKIN_PENDING'}}
      // Consume no response body; the shared fixture records accounting before returning a real Response.
      expect(legacy).toBeInstanceOf(Response)
      if(key)responses.set(key,{body:result,status:201})
      return json(result,201)
    }
    if(url.pathname==='/api/v1/checkins'&&method==='POST'&&body.contractVersion===2){
      const eventId=String(body.completionId),completion=completions.get(eventId)
        ?? [...completions.values()].find(c=>c.refs.includes(eventId))
      if(!completion)return json({error:'completion pending',code:'PRACTICE_COMPLETION_PENDING',retryable:true},409)
      const rewardDate=completion.rewardDate!,prior=base.state.checkins.has(rewardDate)
      if(!prior)base.seedCheckin(rewardDate,'timer',Number(body.minutes))
      associations.set(completion.canonicalCompletionId,rewardDate)
      const awarded=prior?[]:[{type:'checkin',amount:20,referenceId:`checkin:${rewardDate}`}]
      const result={contractVersion:2,eventId,canonicalCompletionId:completion.canonicalCompletionId,rewardDate,rewardTimezone:'UTC',cardDate:completion.cardDate,cardTimezone:'Asia/Shanghai',
        checkin:{id:`checkin:${rewardDate}`,date:rewardDate,source:'timer',minutes:Number(body.minutes)},associated:true,alreadyCheckedIn:prior,
        awarded,points:base.totalPoints(),streak:1,chest:{date:rewardDate,status:'earned'},dailyKnowledgeCardQualification:{status:'pending',date:completion.cardDate,code:'DAILY_CARD_GENERATION_NOT_OPEN'}}
      if(key)responses.set(key,{body:result,status:prior?200:201})
      return json(result,prior?200:201)
    }
    if(url.pathname.startsWith('/api/v1/daily-cards/'))return json({error:'generation not open',code:'DAILY_CARD_GENERATION_NOT_OPEN'},404)
    return base.handler(path,method,body,init)
  }
  return {...base,handler,completions,associations,writes,setOfflineWrites(value:boolean){offlineWrites=value}}
}

function seedObservedTimer(eventId:string,endedAt:string,minutes=10){
  const end=Date.parse(endedAt),startedAt=new Date(end-minutes*60_000).toISOString()
  window.localStorage.setItem(`tingxian-practice-timer:ken:${SCORE_KEY}`,JSON.stringify({sessionId:eventId,userId:'ken',scoreKey:SCORE_KEY,
    startedAt,elapsedSeconds:minutes*60,lastActiveAtMs:end,running:false,paused:true,saved:false,activityEvidenceVersion:1,
    goalActiveIntervals:[{startedAt,endedAt:new Date(end).toISOString()}]}))
}
async function goPractice(){
 const user=userEvent.setup()
 render(<App />)
 await screen.findByRole('heading',{name:'每天，听见一点进步'})
 await user.click(screen.getAllByRole('button',{name:'练习'})[0])
 await screen.findByRole('heading',{name:'看着谱，练起来'})
 return user
}

describe('v2 practice/checkin UI integration',()=>{
 beforeEach(async()=>{
  vi.useFakeTimers({toFake:['Date']})
  vi.setSystemTime(new Date('2026-10-18T17:10:00Z'))
  await clearLocalData();window.localStorage.clear();window.sessionStorage.clear();resetProgressSyncState()
  setMockAuthUser({username:'ken',roles:['learner'],learnerProfile:{dailyGoalMinutes:10,timezone:'UTC',onboardingCompletedAt:'2026-08-30T00:00:00Z'}})
  beginSession('ken');await i18n.changeLanguage('zh');await seedCurrentScoreForTest()
 })
 afterEach(async()=>{cleanup();vi.restoreAllMocks();vi.useRealTimers();await i18n.changeLanguage('zh')})

 it('uses the accepted UTC reward day and Shanghai card day instead of minting an early second reward',async()=>{
  const server=v2Server();mockApiFetch(server.handler)
  seedObservedTimer('utc-evening','2026-10-18T17:00:00Z')
  const user=await goPractice()
  await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
  await user.click(await screen.findByRole('button',{name:'完成今日打卡'}))
  await expect.poll(()=>server.associations.size).toBe(1)
  expect(server.writes.filter(c=>c.path.endsWith('/practice-sessions'))[0]).toMatchObject({idempotencyKey:'timer-v2:utc-evening',body:{contractVersion:2,completionId:'utc-evening',completionTimeSource:'original',activity:{status:'complete'}}})
  expect(server.writes.filter(c=>c.path.endsWith('/checkins'))[0]).toMatchObject({idempotencyKey:'checkin-v2:utc-evening',body:{contractVersion:2,completionId:'utc-evening'}})
  expect(server.writes.filter(c=>c.path.endsWith('/checkins'))[0].body).not.toHaveProperty('date')
  expect([...server.state.checkins.keys()]).toEqual(['2026-10-18'])
  expect(server.state.chests.size).toBe(1);expect(server.totalPoints()).toBe(20)
  expect(await screen.findByText('已完成今日打卡（2026-10-18）！')).toBeInTheDocument()
  await expect.poll(async()=>getRecord<Progress>('progress','current')).toMatchObject({points:20,checkIns:[{date:'2026-10-18'}]})
 })

 it('keeps offline checkin rewards unawarded and delivers practice before its frozen v2 checkin',async()=>{
  const server=v2Server();server.setOfflineWrites(true);mockApiFetch(server.handler)
  seedObservedTimer('offline-event','2026-10-18T17:00:00Z')
  const user=await goPractice()
  await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
  await user.click(await screen.findByRole('button',{name:'完成今日打卡'}))
  expect(await screen.findByText('打卡已保存，奖励日期待联网确认；积分尚未入账')).toBeInTheDocument()
  await expect.poll(async()=>(await listOutboxEntries()).length).toBe(2)
  const queued=await listOutboxEntries(),check=queued.find(e=>e.path==='/checkins')!
  expect(check).toMatchObject({idempotencyKey:'checkin-v2:offline-event',body:{contractVersion:2,completionId:'offline-event'},dependsOn:['timer-v2:offline-event'],status:'pending'})
  expect(server.totalPoints()).toBe(0)
  const progress=await getRecord<Progress>('progress','current')
  expect(progress?.points??0).toBe(0);expect(progress?.checkIns??[]).toHaveLength(0)
  expect(await getAllRecords('pointLedger')).toHaveLength(0)
  server.setOfflineWrites(false)
  await act(async()=>{await flushOutbox({onSynced:()=>requestProgressResync()})})
  await expect.poll(async()=>(await listOutboxEntries()).length).toBe(0)
  expect(server.associations.size).toBe(1);expect(server.totalPoints()).toBe(20)
  const accepted=server.writes.filter(c=>c.path.endsWith('/checkins')).at(-1)!
  expect(accepted.body).toEqual(check.body);expect(accepted.idempotencyKey).toBe(check.idempotencyKey)
 })

 it('keeps the running session, raw score and elapsed time when switching display language',async()=>{
  const server=v2Server();mockApiFetch(server.handler)
  const user=await goPractice()
  const originalScore=await getRecord('scores','current')
  await user.click(screen.getByRole('button',{name:'开始计时'}))
  const key=`tingxian-practice-timer:ken:${SCORE_KEY}`
  const started=JSON.parse(window.localStorage.getItem(key)!)
  await act(async()=>{vi.setSystemTime(new Date(Date.now()+65_000));await i18n.changeLanguage('en')})
  expect(screen.getByRole('button',{name:'Pause'})).toBeInTheDocument()
  expect(screen.getByText('01:05')).toBeInTheDocument()
  expect(screen.getByText('测试练习曲')).toBeInTheDocument()
  expect(JSON.parse(window.localStorage.getItem(key)!)).toMatchObject({sessionId:started.sessionId,running:true,startedAt:started.startedAt})
  expect(await getRecord('scores','current')).toEqual(originalScore)
  expect(server.writes).toHaveLength(0)
  await user.click(screen.getByRole('button',{name:'Pause'}))
  expect(JSON.parse(window.localStorage.getItem(key)!)).toMatchObject({sessionId:started.sessionId,elapsedSeconds:65,running:false})
 })

 it('re-renders the queued duration, then the sync result, without submitting another event on language changes',async()=>{
  const server=v2Server();server.setOfflineWrites(true);mockApiFetch(server.handler)
  seedObservedTimer('locale-event','2026-10-18T17:00:00Z')
  const user=await goPractice()
  await user.click(screen.getByRole('button',{name:'结束并保存'}))
  expect(await screen.findByText('已保存本机，待同步：本次练习 10 分钟。')).toBeInTheDocument()
  const queued=(await listOutboxEntries()).find(e=>e.path==='/practice-sessions')!
  const writeCount=server.writes.length
  await act(async()=>{await i18n.changeLanguage('en')})
  expect(screen.getByText('Saved locally, pending sync: 10 min of practice.')).toBeInTheDocument()
  expect(server.writes).toHaveLength(writeCount)
  expect((await listOutboxEntries()).find(e=>e.path==='/practice-sessions')).toEqual(queued)
  server.setOfflineWrites(false)
  await act(async()=>{await flushOutbox({onSynced:()=>requestProgressResync()})})
  expect(await screen.findByText('Your 10 min practice has synced.')).toBeInTheDocument()
  const afterSync=server.writes.length
  await act(async()=>{await i18n.changeLanguage('zh')})
  expect(screen.getByText('本次练习 10 分钟 已同步保存。')).toBeInTheDocument()
  expect(server.writes).toHaveLength(afterSync)
  expect(server.writes.every(w=>w.idempotencyKey==='timer-v2:locale-event')).toBe(true)
  expect(server.completions.size).toBe(1)
 })

 it('keeps a local-record failure warning after a successful enqueue and after changing language',async()=>{
  const server=v2Server();server.setOfflineWrites(true);mockApiFetch(server.handler)
  seedObservedTimer('local-record-failure','2026-10-18T17:00:00Z')
  const originalPut=db.putRecords
  vi.spyOn(db,'putRecords').mockImplementation(async(store,values)=>{
    if(store==='sessions')throw new Error('local sessions write failed')
    return originalPut(store,values)
  })
  const user=await goPractice()
  await user.click(screen.getByRole('button',{name:'结束并保存'}))
  expect(await screen.findByText(/已保存本机，待同步：本次练习 10 分钟。.*本机记录写入失败/)).toBeInTheDocument()
  expect((await listOutboxEntries()).filter(e=>e.path==='/practice-sessions')).toHaveLength(1)
  const writeCount=server.writes.length
  await act(async()=>{await i18n.changeLanguage('en')})
  expect(screen.getByText(/Saved locally, pending sync: 10 min of practice.*local record could not be written/)).toBeInTheDocument()
  expect(server.writes).toHaveLength(writeCount)
 })

 it('retains a saved v2 event for checkin after timer removal, then records an extra Shanghai session without another reward or retired knowledge-card button',async()=>{
  const server=v2Server();mockApiFetch(server.handler)
  seedObservedTimer('morning-event','2026-10-18T10:00:00Z')
  const user=await goPractice()
  await user.click(screen.getByRole('button',{name:'结束并保存'}))
  await expect.poll(()=>server.completions.has('morning-event')).toBe(true)
  await expect.poll(()=>window.localStorage.getItem(`tingxian-practice-timer:ken:${SCORE_KEY}`)).toBeNull()
  await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled(), { timeout: 5000 })
  await user.click(screen.getByRole('button',{name:'完成今日打卡'}))
  await expect.poll(()=>server.associations.size).toBe(1)
  expect(server.writes.filter(c=>c.path.endsWith('/checkins'))[0].body).toMatchObject({contractVersion:2,completionId:'morning-event'})
  expect(server.completions.get('morning-event')?.cardDate).toBe('2026-10-18')
  cleanup()
  seedObservedTimer('evening-event','2026-10-18T17:00:00Z')
  const user2=userEvent.setup()
  render(<App />)
  await screen.findByRole('heading',{name:'看着谱，练起来'})
  await screen.findByText('测试练习曲')
  expect(screen.queryByRole('button',{name:'关联练习与知识卡'})).not.toBeInTheDocument()
  await waitFor(() => expect(screen.getByRole('button',{name:'结束并保存'})).toBeEnabled())
  await user2.click(screen.getByRole('button',{name:'结束并保存'}))
  await expect.poll(()=>server.completions.has('evening-event')).toBe(true)
  expect(server.completions.get('evening-event')?.cardDate).toBe('2026-10-19')
  expect([...server.associations.values()]).toEqual(['2026-10-18'])
  expect(server.state.checkins.size).toBe(1);expect(server.state.chests.size).toBe(1);expect(server.totalPoints()).toBe(20)
  await expect.poll(async()=>(await getRecord<Progress>('progress','current'))?.checkIns).toHaveLength(1)
 },15_000)
})
