import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

const scripts = ['browser', 'mobile', 'offline']

describe('浏览器回归隔离边界', () => {
  it('浏览器清理等待拥有的进程退出，不被继承的 stderr 管道阻塞', async () => {
    const source = readFileSync('scripts/regression-cdp.mjs', 'utf8')
    const waitForExitSource = source.match(/function waitForExit\(child\) \{[\s\S]*?\n\}/)?.[0]
    expect(waitForExitSource).toBeTruthy()
    const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null })
    const context = { child }
    vm.runInNewContext(`${waitForExitSource}; result = waitForExit(child)`, context)
    let finished = false
    context.result.then(() => { finished = true })
    child.signalCode = 'SIGKILL'
    child.emit('exit', null, 'SIGKILL')
    await Promise.resolve()
    expect(finished).toBe(true)
  })

  for (const name of scripts) {
    const source = readFileSync(`scripts/regression-${name}.mjs`, 'utf8')
    it(`${name}: 子进程不继承 Kimi/MiniMax 配置或 NODE_OPTIONS 注入`, () => {
      const envBlock = source.match(/const spawnedEnv = \{ \.\.\.process\.env \}\nfor \(const key of Object\.keys\(spawnedEnv\)\) \{[\s\S]*?\n\}/)?.[0]
      expect(envBlock).toBeTruthy()
      const context = {
        process: { env: { PATH: '/usr/bin', MOONSHOT_API_KEY: 'secret', KIMI_API_KEY: 'secret', MINIMAX_API_KEY: 'secret', MINIMAX_BASE_URL: 'https://invalid.example', NODE_OPTIONS: '--import=secret.mjs' } },
      }
      vm.runInNewContext(`${envBlock}; result = spawnedEnv`, context)
      expect(context.result).toEqual({ PATH: '/usr/bin' })
    })
    it(`${name}: 新建随机临时库/媒体并强制 API 只绑定本机`, () => {
      expect(source).toContain('mkdtempSync(path.join(tmpdir(),')
      expect(source).toMatch(/API_HOST: '127\.0\.0\.1'.*TINGXIAN_DB: path\.join\(WORK, '.*\.db'\), MEDIA_DIR: path\.join\(WORK, 'media'\)/)
      expect(source).toContain('body?.marker === \'serve-dist\' && body?.target === API')
      expect(source).not.toContain('ensureService(')
    })
  }

  it('指定外部端点但未 opt-in 时，启动服务与测试写入之前退出', () => {
    const result = spawnSync(process.execPath, ['scripts/regression-browser.mjs'], {
      env: { ...process.env, TINGXIAN_URL: 'http://127.0.0.1:9000/', TINGXIAN_API: 'http://127.0.0.1:8789', TINGXIAN_E2E_ALLOW_EXTERNAL: '' },
      encoding: 'utf8',
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('拒绝复用外部服务')
    expect(result.stdout).toBe('')
  })

  it('即使 opt-in，仅提供单端点也拒绝，避免前后端错连', () => {
    const result = spawnSync(process.execPath, ['scripts/regression-browser.mjs'], {
      env: { ...process.env, TINGXIAN_URL: 'http://127.0.0.1:9000/', TINGXIAN_API: '', TINGXIAN_E2E_ALLOW_EXTERNAL: '1' },
      encoding: 'utf8',
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('拒绝复用外部服务')
  })
})
