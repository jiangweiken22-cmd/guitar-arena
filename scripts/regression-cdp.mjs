import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

const browserCandidates = [...new Set([
  process.env.TINGXIAN_BROWSER,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
].filter(Boolean))]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => resolve(address.port))
    })
  })
}

function trimStderr(stderr) {
  const text = stderr.trim().replace(/\s+/g, ' ')
  return text.length > 400 ? `${text.slice(-400)}…` : text
}

function removeProfile(profile) {
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 })
  } catch {
    // Browser shutdown can briefly retain a lock; profile is already isolated and disposable.
  }
}

function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  // Chrome descendants can retain stderr after the owned process has exited.
  return new Promise((resolve) => child.once('exit', resolve))
}

async function waitForTargets(port, state, timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (state.exited) return null
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(500) })
      if (response.ok) {
        const targets = await response.json()
        if (Array.isArray(targets) && targets.some((target) => target.type === 'page')) return targets
      }
    } catch {
      // Browser may need a few polls before its DevTools HTTP endpoint is ready.
    }
    await sleep(100)
  }
  return null
}

/**
 * Launch a disposable headless browser and wait until its CDP page target is live.
 * Chrome is preferred; Edge is a local fallback for machines without a healthy Chrome.
 */
export async function launchCdpBrowser({ env = process.env, width = 390, height = 844, timeoutMs = 8000 } = {}) {
  const attempts = []

  for (const executable of browserCandidates) {
    if (!existsSync(executable)) {
      attempts.push(`${executable}: 不存在`)
      continue
    }

    const port = await getFreePort()
    const profile = mkdtempSync(path.join(tmpdir(), `tingxian-cdp-${process.pid}-`))
    const args = [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--remote-debugging-address=127.0.0.1',
      `--remote-debugging-port=${port}`,
      '--no-first-run',
      '--hide-scrollbars',
      `--window-size=${width},${height}`,
      `--user-data-dir=${profile}`,
      'about:blank',
    ]
    const child = spawn(executable, args, { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    const state = { exited: false, code: null, signal: null, error: null }
    child.stderr?.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-8192) })
    child.once('error', (error) => {
      state.error = error
      state.exited = true
    })
    child.once('exit', (code, signal) => {
      state.exited = true
      state.code = code
      state.signal = signal
    })

    const targets = await waitForTargets(port, state, timeoutMs)
    if (targets) {
      return {
        browserPath: executable,
        browserName: path.basename(path.dirname(path.dirname(path.dirname(executable)))).replace(/\.app$/, ''),
        cdpPort: port,
        profile,
        process: child,
        targets,
        stderr,
        async cleanup() {
          if (child.exitCode === null && child.signalCode === null) {
            try { child.kill('SIGKILL') } catch { /* already exited */ }
            await waitForExit(child)
          }
          removeProfile(profile)
        },
      }
    }

    try { child.kill('SIGKILL') } catch { /* already exited */ }
    await waitForExit(child)
    attempts.push(`${executable}: ${state.error?.message ?? `exit=${state.code ?? 'null'} signal=${state.signal ?? 'none'}`}${trimStderr(stderr) ? ` stderr=${trimStderr(stderr)}` : ''}`)
    removeProfile(profile)
  }

  throw new Error(`CDP 浏览器启动失败。尝试: ${attempts.join('；') || '未找到 Chrome/Edge'}`)
}
