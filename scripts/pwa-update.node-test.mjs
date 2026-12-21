import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { registerServiceWorkerWithPrompt } from '../src/lib/pwaUpdate.ts'

const source = (name) => readFile(new URL(name, import.meta.url), 'utf8')

function fixture({ waiting = true, controller = true, registerError = false } = {}) {
  const worker = Object.assign(new EventTarget(), {
    state: 'installing', messages: [],
    postMessage(value) { this.messages.push(value) },
  })
  const registration = Object.assign(new EventTarget(), {
    waiting: waiting ? worker : null,
    installing: null,
    updates: 0,
    async update() { this.updates++ },
  })
  const container = Object.assign(new EventTarget(), {
    controller: controller ? worker : null,
    async register() {
      if (registerError) throw new Error('offline')
      return registration
    },
  })
  let interval, cleared = false, reloads = 0
  const target = {
    navigator: { serviceWorker: container },
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    setInterval(check) { interval = check; return 1 },
    clearInterval() { cleared = true },
    location: { reload() { reloads++ } },
  }
  return { worker, registration, container, target, tick: () => interval(),
    get reloads() { return reloads }, get cleared() { return cleared } }
}

test('waiting update preserves a running page until its own update action', async () => {
  const f = fixture()
  const appState = { draft: '未保存的草稿', timerSeconds: 42, timerRunning: true }
  let updateSW
  const stop = await registerServiceWorkerWithPrompt('/sw.js', (update) => { updateSW = update }, f.target)
  await Promise.resolve()
  assert.equal(f.registration.updates, 1)
  assert.equal(f.reloads, 0)
  assert.deepEqual(f.worker.messages, [])
  // A legacy controlled document may have live input and a running timer that
  // are not part of the SW lifecycle. Waiting must leave both untouched.
  assert.deepEqual(appState, { draft: '未保存的草稿', timerSeconds: 42, timerRunning: true })
  f.tick()
  await Promise.resolve()
  assert.equal(f.registration.updates, 2)
  assert.equal(f.reloads, 0)
  await updateSW(true)
  assert.deepEqual(f.worker.messages, [{ type: 'SKIP_WAITING' }])
  assert.deepEqual(appState, { draft: '未保存的草稿', timerSeconds: 42, timerRunning: true })
  assert.equal(f.reloads, 0)
  f.container.dispatchEvent(new Event('controllerchange'))
  f.container.dispatchEvent(new Event('controllerchange'))
  assert.equal(f.reloads, 1)
  stop()
  assert.equal(f.cleared, true)
})

test('an update activated by another tab only prompts this page', async () => {
  const f = fixture({ waiting: false })
  let updateSW
  let prompts = 0
  const stop = await registerServiceWorkerWithPrompt('/sw.js', (update) => { prompts++; updateSW = update }, f.target)
  f.container.dispatchEvent(new Event('controllerchange'))
  assert.equal(prompts, 1)
  assert.equal(f.reloads, 0)
  await updateSW(true)
  assert.equal(f.reloads, 1)
  stop()
})

test('newly installed updates prompt; first install and registration failure do not navigate', async () => {
  const f = fixture({ waiting: false })
  let prompts = 0
  const stop = await registerServiceWorkerWithPrompt('/sw.js', () => { prompts++ }, f.target)
  f.registration.installing = f.worker
  f.registration.dispatchEvent(new Event('updatefound'))
  f.worker.state = 'installed'
  f.worker.dispatchEvent(new Event('statechange'))
  assert.equal(prompts, 1)
  assert.equal(f.reloads, 0)
  stop()

  const first = fixture({ waiting: false, controller: false })
  const stopFirst = await registerServiceWorkerWithPrompt('/sw.js', () => assert.fail('first install should not prompt'), first.target)
  first.container.controller = first.worker
  first.container.dispatchEvent(new Event('controllerchange'))
  assert.equal(first.reloads, 0)
  stopFirst()

  const firstWaiting = fixture({ waiting: true, controller: false })
  let firstWaitingPrompts = 0
  const stopFirstWaiting = await registerServiceWorkerWithPrompt('/sw.js', () => { firstWaitingPrompts++ }, firstWaiting.target)
  assert.equal(firstWaitingPrompts, 0, 'first install waiting worker must not show an update prompt')
  stopFirstWaiting()

  const offline = fixture({ registerError: true })
  await registerServiceWorkerWithPrompt('/sw.js', () => assert.fail('offline should not prompt'), offline.target)
  assert.equal(offline.reloads, 0)
})

test('production entry has one global toast host and no plugin auto-reload registration', async () => {
  const [main, config, toast, prepareDeploy] = await Promise.all([
    source('../src/main.tsx'), source('../vite.config.ts'), source('../src/lib/pwaUpdateToast.ts'), source('./prepare-deploy.mjs'),
  ])
  assert.doesNotMatch(main, /virtual:pwa-register|window\.location\.reload\(/)
  assert.match(config, /registerType:\s*'prompt'/)
  assert.match(config, /injectRegister:\s*false/)
  assert.match(config, /skipWaiting:\s*false/)
  assert.match(config, /clientsClaim:\s*true/)
  assert.match(prepareDeploy, /event\.data\?\.type === ['"]SKIP_WAITING['"]/)
  assert.doesNotMatch(prepareDeploy, /install['"]?\s*,?\s*\(\)\s*=>\s*\{\s*self\.skipWaiting\(\)/)
  assert.doesNotMatch(prepareDeploy, /self\.addEventListener\(['"]install['"],\s*\(\)\s*=>\s*\{\s*self\.skipWaiting\(\)\s*\}\)/)
  assert.match(toast, /duration:\s*Infinity/)
  assert.match(toast, /id:\s*'pwa-update-ready'/)
  assert.match(toast, /updateSW\(true\)/)
  assert.match(toast, /i18n\.t\('pwa\.updateReady'\)/)
  assert.equal((main.match(/<Toaster /g) ?? []).length, 2, 'one host in each mutually exclusive entry branch')
})
