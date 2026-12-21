import { useTranslation } from 'react-i18next'
import i18n from '../i18n'

// Authentication copy only; usernames, display names and server errors stay verbatim.
export const authEnglish: Record<string, string> = {
  '练吉他': 'Lianjita', '让音乐陪伴每一个喜欢的你': 'Music for every step of your journey',
  '音乐点亮成长': 'Grow with music', '每天，': 'Every day,', '听见': 'hear ', '一点进步': 'your progress',
  '琴声让王国的星星亮起来，': 'Let your guitar light up the kingdom,', '也让更好的你慢慢出现～': 'and grow a little with every practice.',
  '和胖哒一起，把练习变成日常～': 'Make practice a habit with Pangda.',
  '登录或注册': 'Sign in or register', '登录': 'Sign in', '注册': 'Register',
  '用户名': 'Username', '密码': 'Password', '请输入账号': 'Enter your username', '请输入密码': 'Enter your password',
  '隐藏密码': 'Hide password', '显示密码': 'Show password',
  '忘记密码？请联系老师或管理员重置': 'Forgot your password? Ask your teacher or an administrator to reset it.',
  '登录中…': 'Signing in…', '还没有账号？': 'New here?', '注册新账号': 'Create an account', '管理登录': 'Admin sign-in',
  '注册申请已提交': 'Registration submitted', '账号 ': 'Account ',
  ' 已进入审核队列。管理员审核通过后，你就可以用这个账号登录练吉他。': ' is awaiting review. Once an administrator approves it, you can use it to sign in to Lianjita.',
  '返回登录': 'Back to sign-in', '注册用户名': 'Registration username', '给自己起一个账号名': 'Choose a username',
  '昵称': 'Display name', '比如：小明': 'For example: Alex', '注册密码': 'Registration password', '设置一个密码': 'Choose a password',
  '密码强度：{{strength}}': 'Password strength: {{strength}}', '弱': 'Weak', '中': 'Medium', '强': 'Strong',
  '同意服务条款': 'Agree to the terms of service', '我已阅读并同意服务条款': 'I have read and agree to the terms of service',
  '提交中…': 'Submitting…', '提交注册': 'Submit registration', '已经有账号啦？': 'Already have an account?', '已有账号？去登录': 'Sign in to your account',
  '支持的身份': 'Supported roles', '选择你的身份，开启音乐之旅': 'Choose a role to start your music journey',
  '点一下卡片，直接填入演示账号': 'Tap a card to fill in a demo username',
  '{{role}}演示账号：{{account}}；角色：{{character}}': '{{role}} demo account: {{account}}; character: {{character}}',
  '{{character}}角色图': '{{character}} character artwork',
  '学员': 'Learner', '教师': 'Teacher', '管理员': 'Administrator', '胖哒': 'Pangda', '墨墨': 'Momo', '阿蒙': 'Ameng',
  '在音乐中遇见更好的自己': 'Grow with every note', '用音乐点亮更多学员': 'Help more learners shine through music', '让美妙的音乐传递更远': 'Bring music to more people',
  '练吉他 · 音乐让成长更美好': 'Lianjita · Grow with music',
  '现在连不上服务器，请检查网络后再试。': 'Cannot reach the server. Check your connection and try again.',
  '登录没有成功，请稍后再试。': 'Sign-in failed. Please try again later.',
  '本机数据同步': 'Sync local data', '把本机练习数据同步到云端？': 'Sync this device’s practice data to the cloud?',
  '这台设备上保存着你的曲谱和练习记录。同步到云端后，换设备也能接着练；本机的数据会原样保留。': 'Your scores and practice records are saved on this device. Sync them to keep practicing on other devices. The local data will be retained.',
  '同步到云端': 'Sync to the cloud', '暂不，下次再问': 'Not now, ask me next time', '正在同步，请稍等…': 'Syncing, please wait…',
  '同步完成啦！曲谱 {{scores}} 首、练习记录 {{records}} 条都已安全上云。': 'Sync complete! {{scores}} scores and {{records}} practice records are now saved in the cloud.',
  '开始今天的练习': 'Start today’s practice', '有 {{failed}} 条记录没能同步成功。本机数据都在，可以重试。': '{{failed}} records could not be synced. Your local data is retained; you can try again.',
  '再试一次': 'Try again', '先进入应用': 'Continue to the app',
}

const namespace = 'auth'
i18n.addResourceBundle('zh', namespace, Object.fromEntries(Object.keys(authEnglish).map((key) => [key, key])))
i18n.addResourceBundle('en', namespace, authEnglish)
export type AuthMessage = string | { key: string }
export function authText(key: string, values?: Record<string, string | number>): string {
  return String(i18n.t(key, { ...values, ns: namespace, keySeparator: false, nsSeparator: false, defaultValue: key }))
}
export function useAuthText() { useTranslation(namespace); return authText }
export function renderAuthMessage(message: AuthMessage): string { return typeof message === 'string' ? message : authText(message.key) }
