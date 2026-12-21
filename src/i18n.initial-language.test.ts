import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => { localStorage.removeItem('lianjita-language'); document.documentElement.lang = 'zh-CN' })

it('applies the persisted language to the document on first load and keeps changes in sync', async () => {
  localStorage.setItem('lianjita-language', 'en')
  document.documentElement.lang = 'zh-CN'
  vi.resetModules()
  const { default: freshI18n } = await import('./i18n')
  expect(freshI18n.resolvedLanguage).toBe('en')
  expect(document.documentElement.lang).toBe('en')
  await freshI18n.changeLanguage('zh')
  expect(document.documentElement.lang).toBe('zh-CN')
  expect(localStorage.getItem('lianjita-language')).toBe('zh')
})
