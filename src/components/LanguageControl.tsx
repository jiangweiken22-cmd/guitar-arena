import { Globe2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

export function LanguageControl() {
  const { i18n, t } = useTranslation()
  const language = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'zh'
  return <div className="language-control" role="group" aria-label={t('app.language')}>
    <Globe2 size={16} aria-hidden="true" />
    <button type="button" aria-pressed={language === 'zh'} onClick={() => void i18n.changeLanguage('zh')}>{t('app.chinese')}</button>
    <button type="button" aria-pressed={language === 'en'} onClick={() => void i18n.changeLanguage('en')}>{t('app.english')}</button>
  </div>
}
