import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import App from './App'
import './i18n'
import './styles/game-ui.css'
import './styles/nunito.css'
/* Wave 2 · 品牌标记统一层：文件内 §0.1 要求放在全部 CSS import 的最后 */
import './styles/duo-brand.css'
/* 第三轮收口层：必须最后导入（main.tsx 是 CSS 副作用链的末端） */
import './styles/duo-final.css'
/* 第九轮 Duolingo 对齐层：theme-library 先把主题令牌桥接到统一变量，
   四个 *-layout 层再以更高特异度收口布局，必须排在 duo-final 之后。 */
import './styles/theme-library.css'
import './styles/home-layout.css'
import './styles/practice-layout.css'
import './styles/rewards-layout.css'
import './styles/secondary-layout.css'
/* 壳层 chrome 收口：<1280px 不再渲染空壳顶栏（问候语由首页页首承担） */
import './styles/shell-chrome.css'
import './styles/account-layout.css'
import './styles/adventure-layout.css'
import './styles/design-system-v3.css'
import './components/guitar/guitar-pedagogy.css'
import './components/guitar/guitar-toolbox.css'
import './styles/duolingo-v6-pages-bc.css'
import './styles/duolingo-v6-pages-c.css'
import './styles/duolingo-v6-shell.css'
import './styles/duolingo-v7-brand-login.css'
import './styles/duolingo-v7-pages-master.css'
import { applyThemeForAccount } from './lib/theme'
import { startOutboxAutoFlush } from './lib/api/outbox'
import { installImageFallback } from './lib/imageFallback'
import { registerServiceWorkerWithPrompt } from './lib/pwaUpdate'
import { showServiceWorkerUpdatePrompt } from './lib/pwaUpdateToast'

const root = document.getElementById('root')

if (!root) {
  throw new Error('找不到应用挂载节点')
}

// The plugin's registration helper also reloads on another tab's activation.
// Keep generated offline caches, but let only this page's update action navigate.
if (import.meta.env.PROD) {
  void registerServiceWorkerWithPrompt(`${import.meta.env.BASE_URL}sw.js`, showServiceWorkerUpdatePrompt)
}
// 图片加载失败全局兜底(规格 P11):任何 img 破图都换成内联占位,不出现裂图
installImageFallback()
// 离线补传:断网期间落入 syncOutbox 的打卡等 mutation,恢复网络后自动重放(规格 P9)
startOutboxAutoFlush()

/* P2 独立管理后台:/admin/* 按 pathname 分流,后台包延迟加载(不进入学员 bundle 主线) */
const isAdminPath = window.location.pathname === '/admin' || window.location.pathname.startsWith('/admin/')
applyThemeForAccount(null)
if (isAdminPath) {
  void import('./components/admin/AdminApp').then(({ AdminApp }) => {
    createRoot(root).render(<StrictMode><AdminApp /><Toaster position="top-center" richColors closeButton /></StrictMode>)
  })
} else {
  createRoot(root).render(<StrictMode><App /><Toaster position="top-center" richColors closeButton /></StrictMode>)
}
