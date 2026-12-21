import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, AudioLines, Cake, CalendarDays, Check, ChevronLeft, ChevronRight, Clock, Crown, Guitar, Heart, Palette, Pencil, Plus, Sparkles, Star, User, Users } from 'lucide-react'
import { type Progress } from '../domain/progress'
import { avatarInventoryId } from '../domain/avatar'
import { ScoreUploadPage } from '../components/scores/ScoreUploadPage'
import { currentSessionUsername, updateAccount, type Account } from '../domain/accounts'
import { AGE_GROUPS, buildPersonalWorldProfile, buildStoryline, DAILY_GOAL_OPTIONS, FAVORITE_ELEMENT_OPTIONS, getWorldTheme, PERSONALITY_OPTIONS, sanitizeCustomPrompt, sanitizeText, SKILL_STAGES, WORLD_THEMES, type PersonalWorldProfile, type WorldTheme } from '../domain/world'
import { DEFAULT_CHARACTER_ASSETS, PACK_SPEAKERS } from '../domain/encouragements'
import {
  approveCharacterAsset,
  buildCharacterPromptPreview,
  characterImageUrl,
  confirmCharacterGeneration,
  createCharacterDraft,
  fetchCharacters,
  pendingImageUrl,
  regenerateCharacter,
  rejectCharacterAsset,
  setCharacterCompanion,
  setCharacterProtagonist,
  type CharacterDraftInput,
  type CharacterView,
} from '../lib/api/characters'
import { GuideLine, seedExampleScoreIfNeeded } from './shared'
import { getSessionUser } from '../lib/api/auth'
import { fetchCapabilities } from '../lib/api/capabilities'
import { BrandLogo } from '../components/BrandLogo'
import './onboarding.css'

/** 世界场景图:手机竖屏(≤767px)优先使用 9:16 独立构图批次,桌面/无手机图时用 16:9 主图。 */
function SceneImg({ theme, className, alt, variant = 'scene' }: { theme: WorldTheme; className?: string; alt: string; variant?: 'scene' | 'thumbnail' }) {
  /* 主题卡固定用横幅缩略图；确认世界与侧栏才按设备切换 16:9 / 9:16 场景。 */
  if (variant === 'thumbnail') return <img className={className} src={theme.thumbnailAsset ?? theme.sceneAsset} alt={alt} />
  if (!theme.sceneAssetMobile) return <img className={className} src={theme.sceneAsset} alt={alt} />
  return (
    <picture>
      <source media="(max-width: 767px)" srcSet={theme.sceneAssetMobile} />
      <img className={className} src={theme.sceneAsset} alt={alt} />
    </picture>
  )
}

const ONBOARDING_COLOR_SWATCHES = ['#5d8a4f', '#7d6bc4', '#8ecae6', '#3d5a99', '#6fa8dc', '#2a6f97', '#e2725b', '#ff9fb2', '#ffd166', '#8a6f4d']

/* 四步引导步骤名(用于顶部步骤指示器;各步 h1 不带「第 N 步:」前缀,对齐原型标题口径) */
const OB_STEP_TITLES = ['认识你', '选择世界', '创建角色', '确认世界']

/* 置顶四站音乐岛闯关路径（使用内联矢量 SVG 图标，零系统 Emoji） */
const OB_ISLAND_STATIONS = [
  { step: 1, label: '认识伙伴' },
  { step: 2, label: '音乐世界' },
  { step: 3, label: '集结乐队' },
  { step: 4, label: '登台出发' },
] as const

function ObStationSvg({ step }: { step: 1 | 2 | 3 | 4 }) {
  switch (step) {
    case 1:
      /* 音乐小岛 */
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 17.5C5.5 14 8.5 12.5 12 12.5C15.5 12.5 18.5 14 21 17.5" />
          <path d="M2.5 19.5C5 18.4 7.5 18.4 10 19.5C12.5 20.6 15 20.6 17.5 19.5C19 18.8 20.3 18.8 21.5 19.5" />
          <path d="M12 12.5V6.5" />
          <path d="M12 6.5C10.5 4.8 8.3 4.8 7 6.2" />
          <path d="M12 6.5C13.5 4.8 15.7 4.8 17 6.2" />
        </svg>
      )
    case 2:
      /* 调色盘 */
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3.5C7 3.5 3.5 7 3.5 11.8C3.5 16.5 7 20 11.5 20C12.8 20 13.7 19.1 13.7 17.9C13.7 17.2 13.5 16.7 13.5 16.2C13.5 15.2 14.3 14.5 15.3 14.5H17.2C19.6 14.5 21 12.8 21 10.6C21 6.5 16.9 3.5 12 3.5Z" />
          <circle cx="8" cy="11" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="11" cy="7.8" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="15.3" cy="8.5" r="1.1" fill="currentColor" stroke="none" />
        </svg>
      )
    case 3:
      /* 音符乐队 */
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9.5 17V6.5L19 4.5V15" />
          <circle cx="7" cy="17.5" r="2.5" fill="currentColor" stroke="none" />
          <circle cx="16.5" cy="15.5" r="2.5" fill="currentColor" stroke="none" />
          <path d="M9.5 10.2L19 8.2" />
        </svg>
      )
    case 4:
      /* 吉他星章 */
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3.2L14.5 8.5L20.3 9.3L16 13.3L17.1 19L12 16.2L6.9 19L8 13.3L3.7 9.3L9.5 8.5L12 3.2Z" />
        </svg>
      )
  }
}

/* 第一步 2×2 每日目标趣味徽章（均带 aria-hidden 以保持按钮可访问名精确为「10 分钟」等） */
const OB_GOAL_META: Record<number, { icon: string; tag: string }> = {
  10: { icon: '🌱', tag: '轻松热身' },
  15: { icon: '🎵', tag: '每天进步' },
  20: { icon: '🔥', tag: '稳步闯关' },
  30: { icon: '🏆', tag: '琴房高手' },
}

/* 第二步三张主世界大卡:guitar-theme 三主题素材(均在发布白名单),其余世界进「更多世界」次级区 */
const OB_MAIN_THEME_IDS = new Set(['light-guardian', 'rainbow-pony-fantasy', 'brick-space-adventure'])

/* 每周练习次数选项(与设置页「练习目标」同口径;第一步表单接线到 goal.weeklySessions) */
const WEEKLY_SESSION_OPTIONS = [3, 4, 5, 6, 7] as const

const DEFAULT_CHARACTER_PERSONALITIES: Record<string, string> = {
  '胖哒': '暖心鼓励队长',
  '墨墨': '傲娇摇滚主音',
  '栗栗': '热血小教练',
  '阿橘': '元气催练官',
  '阿蒙': '好奇同桌',
  '奇奇': '捣蛋彩蛋制造者',
}

type OnboardingCharacterDraft = {
  key: 'protagonist' | `companion-${number}`
  role: 'protagonist' | 'companion'
  input: CharacterDraftInput
  prompt: string
}

const GENERATING_CHARACTER_STATES = new Set(['queued', 'pending', 'running'])

function characterErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '角色生成没有提交成功，请稍后再试。'
}

/* 第二步世界卡的一句描述(纯展示文案,按主题 id 映射;数据模型 WORLD_THEMES 不动) */
const OB_THEME_BLURBS: Record<string, string> = {
  'starlight-forest': '萤火虫与星星灯笼点亮的夜晚森林',
  'crystal-castle': '水晶与星光砌成的闪亮城堡',
  'cloud-kingdom': '蓬松云朵搭成的柔软王国',
  'space-voyage': '乘着飞船掠过星球与银河',
  'ice-school': '雪花与冰晶装点的闪亮学园',
  'ocean-dream': '海浪、贝壳与珊瑚的蓝色幻想',
  'light-guardian': '星光回廊环绕着金色音乐舞台',
  'rainbow-pony-fantasy': '彩虹与云朵点亮空中的音乐花园',
  'brick-space-adventure': '乘着积木飞船探索明亮星球',
  'custom-world': '用你喜欢的元素，搭一个专属世界',
}

/* 桌面左插画上叠的迎接语(纯装饰,参考「练吉他-引导*-桌面」左侧大字;步骤 2 桌面无插画带) */
const OB_ART_CAPTIONS: Record<number, { title: string; sub: (avatarName: string) => string }> = {
  1: { title: '你好呀！', sub: (name) => `我是${name}，从今天开始，让我陪你在音乐的世界里一点点进步～` },
  3: { title: '和我一起', sub: () => '组建专属练琴小队吧！' },
  4: { title: '一切准备好了！', sub: () => '这是属于你的练琴世界～' },
}

/* 每一步 h1 下的一句副标题(纯展示,h1 文案保持契约测试口径) */
const OB_STEP_SUBS: Record<number, string> = {
  1: '先和我聊聊你吧，让我们一起定制专属的音乐之旅～',
  2: '每个世界都有独特的故事和风格，你可以自由选择并定制自己的世界',
  3: '和我一起，组建专属练琴小队吧～',
  4: '世界建成啦，看看你的小队，满意就出发吧～',
}

/* 普通账号的世界主题只选择默认 IP 的场景；Ken 的旧 world 仍使用原有
   legacy stage。不能把旧故事包的狐狸/外星人和水晶城堡偷偷写进普通账号。 */
const DEFAULT_THEME_STAGE: Record<string, string> = {
  'starlight-forest': 'scene-forest',
  'crystal-castle': 'scene-starrynight',
  'cloud-kingdom': 'scene-clouds',
  'space-voyage': 'scene-space',
  'ice-school': 'scene-starrynight',
  'ocean-dream': 'scene-island',
  'light-guardian': 'scene-light-guardian',
  'rainbow-pony-fantasy': 'scene-rainbow-pony-fantasy',
  'brick-space-adventure': 'scene-blocks-space-adventure',
  'custom-world': 'scene-musicroom',
}

export function OnboardingFlow({ account, progress, update, onDone, onLogout, onSkip }: { account: Account; progress: Progress; update: (next: Progress) => void; onDone: (account: Account) => void; onLogout: () => void; onSkip?: () => void }) {
  const [step, setStep] = useState(1)
  /* 第一步:认识你 */
  const [childName, setChildName] = useState('')
  const [ageGroup, setAgeGroup] = useState('')
  const [skillStage, setSkillStage] = useState('')
  const [dailyMinutes, setDailyMinutes] = useState<number>(() => {
    const session = getSessionUser()
    const goal = session?.username === account.username ? session.learnerProfile?.dailyGoalMinutes : null
    return typeof goal === 'number' && (DAILY_GOAL_OPTIONS as readonly number[]).includes(goal) ? goal : 30
  })
  const dailyGoalEdited = useRef(false)
  useEffect(() => {
    let active = true
    const session = getSessionUser()
    if (session?.username === account.username && session.learnerProfile) return
    void fetchCapabilities().then(({ defaultDailyGoalMinutes }) => {
      if (active && !dailyGoalEdited.current && typeof defaultDailyGoalMinutes === 'number' && (DAILY_GOAL_OPTIONS as readonly number[]).includes(defaultDailyGoalMinutes)) setDailyMinutes(defaultDailyGoalMinutes)
    }).catch(() => undefined)
    return () => { active = false }
  }, [account.username])
  const [weeklySessions, setWeeklySessions] = useState<number>(5)
  /* 第二步:选择世界 */
  const [themeId, setThemeId] = useState(WORLD_THEMES[0].id)
  const [customThemeName, setCustomThemeName] = useState('')
  const [primaryColor, setPrimaryColor] = useState('')
  const [secondaryColor, setSecondaryColor] = useState('')
  const [elements, setElements] = useState<string[]>([])
  const [customPrompt, setCustomPrompt] = useState('')
  /* 故事主线(原型「我的世界故事主线」输入;留空则完成引导时按世界档案自动生成) */
  const [customStoryline, setCustomStoryline] = useState('')
  /* 第三步:创建角色 */
  const [protagonistName, setProtagonistName] = useState(account.username === 'ken' ? '' : '胖哒')
  const [personality, setPersonality] = useState(account.username === 'ken' ? '' : DEFAULT_CHARACTER_PERSONALITIES['胖哒'])
  const [customPersonality, setCustomPersonality] = useState('')
  const [appearance, setAppearance] = useState('')
  const [companionCount, setCompanionCount] = useState(account.username === 'ken' ? 3 : 5)
  const [companions, setCompanions] = useState<Array<{ name: string; personality: string }>>(() => {
    if (account.username === 'ken') return Array.from({ length: 5 }, () => ({ name: '', personality: '' }))
    return ['墨墨', '栗栗', '阿橘', '阿蒙', '奇奇'].map((name) => ({ name, personality: DEFAULT_CHARACTER_PERSONALITIES[name] }))
  })
  const [world, setWorld] = useState<PersonalWorldProfile | null>(null)
  const [promptEdits, setPromptEdits] = useState<Record<string, string>>({})
  const [generatedCharacters, setGeneratedCharacters] = useState<CharacterView[]>([])
  const [characterBusy, setCharacterBusy] = useState(false)
  const [characterError, setCharacterError] = useState<string | null>(null)
  const [characterNotices, setCharacterNotices] = useState<Record<string, string>>({})
  const createdCharacterIds = useRef<Record<string, string>>({})
  const confirmedCharacters = useRef<Record<string, CharacterView>>({})
  const pendingReplaceCompanionRef = useRef<Record<number, boolean>>({})
  const theme = getWorldTheme(themeId)
  const worldName = themeId === 'custom-world' ? (sanitizeText(customThemeName, 12) || '我的音乐世界') : theme.name
  const displayName = childName.trim() || '练习者'
  /* 普通账号的引导视觉固定使用默认六角色；世界主题只负责场景和配色。
     Ken 继续沿用一一女王与原故事伙伴，避免把私人角色混进默认用户。 */
  const onboardingPackId = account.username === 'ken' ? theme.fallbackPackId : 'default-six'
  const fallbackSpeakers = PACK_SPEAKERS[onboardingPackId] ?? []
  const fallbackAvatarName = account.username === 'ken' ? theme.fallbackAvatarName : '胖哒'
  const fallbackAvatarAsset = account.username === 'ken' ? theme.fallbackAvatarAsset : DEFAULT_CHARACTER_ASSETS.pangda
  /* 配角预览只使用配角池。default-six 的第 0 位是主角胖哒；若直接按
     fallbackSpeakers[index] 取图，伙伴 1 会错误地再显示一只胖哒。 */
  const companionSpeakers = fallbackSpeakers.filter((speaker) => speaker.name !== fallbackAvatarName)
  const usingDefaultTeam = account.username !== 'ken'
  /* 输入即时去掉脚本字符;长度由 maxLength 限制,提交时统一 sanitize */
  const stripUnsafe = (value: string) => value.replace(/[<>`${}\\]/g, '')
  const infoReady = childName.trim().length > 0 && (DAILY_GOAL_OPTIONS as readonly number[]).includes(dailyMinutes)
  const worldReady = themeId !== 'custom-world' || customThemeName.trim().length > 0
  const activeCompanions = companions.slice(0, companionCount)
  const personalityFinal = personality === '自定义' ? customPersonality.trim() : personality
  const charactersReady = protagonistName.trim().length > 0 && personalityFinal.length > 0 && activeCompanions.every((item) => item.name.trim().length > 0)
  const defaultCompanionNames = ['墨墨', '栗栗', '阿橘', '阿蒙', '奇奇']
  const defaultCompanionPersonalities = defaultCompanionNames.map((name) => DEFAULT_CHARACTER_PERSONALITIES[name])
  const characterDrafts = useMemo<OnboardingCharacterDraft[]>(() => {
    const colors = [primaryColor || theme.primaryColor, secondaryColor || theme.secondaryColor]
    const favoriteElements = elements.length ? elements : [...theme.elements]
    const draft = (
      key: OnboardingCharacterDraft['key'],
      role: OnboardingCharacterDraft['role'],
      name: string,
      rolePersonality: string,
      speciesOrType: string,
      clothing: string,
      extraRequest?: string,
    ): OnboardingCharacterDraft => {
      const input: CharacterDraftInput = {
        name: sanitizeText(name, 12),
        speciesOrType,
        personality: sanitizeText(rolePersonality, 12) || '友善',
        clothing,
        colorPalette: colors,
        favoriteElements,
        ...(extraRequest ? { extraRequest } : {}),
      }
      return { key, role, input, prompt: buildCharacterPromptPreview(input) }
    }
    const result: OnboardingCharacterDraft[] = []
    const protagonistChanged = sanitizeText(protagonistName, 12) !== fallbackAvatarName
      || sanitizeText(personalityFinal, 12) !== DEFAULT_CHARACTER_PERSONALITIES[fallbackAvatarName]
      || appearance.trim().length > 0
    if (protagonistChanged && protagonistName.trim()) {
      result.push(draft(
        'protagonist',
        'protagonist',
        protagonistName,
        personalityFinal,
        '原创吉他学习主角',
        appearance.trim() || '适合练琴冒险的演出服',
        appearance.trim() ? sanitizeText(appearance, 60) : undefined,
      ))
    }
    activeCompanions.forEach((companion, index) => {
      if (sanitizeText(companion.name, 12) === defaultCompanionNames[index]
        && sanitizeText(companion.personality, 12) === defaultCompanionPersonalities[index]) return
      result.push(draft(
        `companion-${index}`,
        'companion',
        companion.name,
        companion.personality,
        '原创吉他学习伙伴',
        '适合练琴冒险的伙伴服装',
      ))
    })
    return result
  }, [activeCompanions, appearance, elements, fallbackAvatarName, personalityFinal, primaryColor, protagonistName, secondaryColor, theme])
  const hasCustomCharacters = characterDrafts.length > 0
  const promptReady = characterDrafts.every((draft) => (promptEdits[draft.key] ?? draft.prompt).trim().length >= 10)
  const generatedCharacterFor = (key: OnboardingCharacterDraft['key']) => {
    const id = createdCharacterIds.current[key]
    return id ? generatedCharacters.find((character) => character.id === id) : undefined
  }
  const approvedCharacterImage = (key: OnboardingCharacterDraft['key'], fallback: string) => {
    const character = generatedCharacterFor(key)
    return character?.approvedAsset?.assetPath ? characterImageUrl(character) ?? fallback : fallback
  }
  const buildWorld = () => buildPersonalWorldProfile({
    userId: account.username,
    themeId,
    themeName: worldName,
    primaryColor: primaryColor || theme.primaryColor,
    secondaryColor: secondaryColor || theme.secondaryColor,
    favoriteElements: elements.length ? elements : [...theme.elements],
    customPrompt: customPrompt.trim() ? sanitizeCustomPrompt(customPrompt) : undefined,
    protagonistName: sanitizeText(protagonistName, 12) || fallbackAvatarName,
    protagonistPersonality: sanitizeText(personalityFinal, 12) || '好奇',
    protagonistAppearance: appearance.trim() ? sanitizeText(appearance, 60) : undefined,
    companions: activeCompanions.map((item) => ({ name: sanitizeText(item.name, 12), personality: sanitizeText(item.personality, 12) || '友善' })),
  })
  const refreshCharacterStatus = async () => {
    try {
      const result = await fetchCharacters()
      const ids = new Set(Object.values(createdCharacterIds.current))
      setGeneratedCharacters(result.characters.filter((character) => ids.has(character.id)))
      setCharacterError(null)
    } catch (error) {
      setCharacterError(characterErrorMessage(error))
    }
  }

  useEffect(() => {
    if (step !== 4 || !generatedCharacters.some((character) => GENERATING_CHARACTER_STATES.has(character.generation?.status ?? ''))) return
    const timer = window.setInterval(() => { void refreshCharacterStatus() }, 5000)
    return () => window.clearInterval(timer)
  }, [step, generatedCharacters])

  /* 第三步按钮:先创建变更角色草稿并确认提示词；默认六人小队不发任何角色 mutation。 */
  const generateWorld = async () => {
    if (characterBusy || !charactersReady || !promptReady) return
    setCharacterBusy(true)
    setCharacterError(null)
    try {
      const queuedCharacters: CharacterView[] = []
      for (const draft of characterDrafts) {
        const alreadyConfirmed = confirmedCharacters.current[draft.key]
        if (alreadyConfirmed) {
          queuedCharacters.push(alreadyConfirmed)
          continue
        }
        let characterId = createdCharacterIds.current[draft.key]
        if (!characterId) {
          const { character } = await createCharacterDraft(draft.input)
          characterId = character.id
          createdCharacterIds.current[draft.key] = characterId
        }
        const { character } = await confirmCharacterGeneration(characterId, {
          prompt: (promptEdits[draft.key] ?? draft.prompt).trim(),
        })
        confirmedCharacters.current[draft.key] = character
        queuedCharacters.push(character)
      }
      setGeneratedCharacters(queuedCharacters)
    } catch (error) {
      setCharacterError(characterErrorMessage(error))
      setCharacterBusy(false)
      return
    }
    const profile = buildWorld()
    setWorld(profile)
    updateAccount(account.username, (current) => ({
      ...current,
      profile: {
        childName: displayName,
        favorites: [...profile.world.favoriteElements, profile.world.customPrompt].filter(Boolean).join('、'),
        /* 普通账号只使用默认六角色；Ken 才保留自己的故事包。 */
        storyPackId: onboardingPackId,
        storyline: current.profile?.storyline ?? '',
        characterNames: current.profile?.characterNames,
        goal: { weeklySessions, dailyMinutes },
        onboarded: false,
        ageGroup,
        skillStage,
        world: profile,
      },
    }))
    setStep(4)
    setCharacterBusy(false)
  }
  const mutateCharacter = async (
    character: CharacterView,
    action: () => Promise<{ character: CharacterView }>,
    notice?: string,
  ) => {
    if (characterBusy) return
    setCharacterBusy(true)
    setCharacterError(null)
    try {
      const result = await action()
      setGeneratedCharacters((current) => current.map((item) => item.id === character.id ? result.character : item))
      if (notice) setCharacterNotices((current) => ({ ...current, [character.id]: notice }))
    } catch (error) {
      setCharacterError(characterErrorMessage(error))
    } finally {
      setCharacterBusy(false)
    }
  }
  const approveAndPlaceCharacter = async (character: CharacterView, role: OnboardingCharacterDraft['role']) => {
    if (characterBusy) return
    setCharacterBusy(true)
    setCharacterError(null)
    try {
      const approved = await approveCharacterAsset(character.id)
      // Approval and stage placement are separate server mutations. Persist the
      // approved image in local UI immediately so a placement retry never asks
      // the child to regenerate or approve the same image again.
      setGeneratedCharacters((current) => current.map((item) => item.id === character.id ? approved.character : item))
      const placed = role === 'protagonist'
        ? await setCharacterProtagonist(character.id)
        : await setCharacterCompanion(character.id, { active: true })
      setGeneratedCharacters((current) => current.map((item) => item.id === character.id ? placed.character : item))
      setCharacterNotices((current) => ({
        ...current,
        [character.id]: role === 'protagonist' ? '已批准并替换主角槽位' : '已批准并加入伙伴槽位',
      }))
    } catch (error) {
      setCharacterError(characterErrorMessage(error))
      setCharacterNotices((current) => ({
        ...current,
        [character.id]: '形象已保留；若尚未加入小队，请直接重试设置槽位。',
      }))
    } finally {
      setCharacterBusy(false)
    }
  }
  const placeApprovedCharacter = async (character: CharacterView, role: OnboardingCharacterDraft['role']) => {
    if (characterBusy) return
    setCharacterBusy(true)
    setCharacterError(null)
    try {
      const placed = role === 'protagonist'
        ? await setCharacterProtagonist(character.id)
        : await setCharacterCompanion(character.id, { active: true })
      setGeneratedCharacters((current) => current.map((item) => item.id === character.id ? placed.character : item))
      setCharacterNotices((current) => ({
        ...current,
        [character.id]: role === 'protagonist' ? '已替换主角槽位' : '已加入伙伴槽位',
      }))
    } catch (error) {
      setCharacterError(characterErrorMessage(error))
    } finally {
      setCharacterBusy(false)
    }
  }
  const finish = () => {
    const finalWorld = world ?? buildWorld()
    /* 故事主线:第二步「我的世界故事主线」手填优先,留空则按世界档案自动生成(写入既有 profile.storyline) */
    const storyline = customStoryline.trim() ? sanitizeText(customStoryline, 50) : buildStoryline(finalWorld, displayName)
    /* 自定义人物名:主角/配角映射到 fallback 形象与说话人池,引导、彩蛋、设置页同步生效;
       配角跳过与主角 fallback 同名的说话人,避免覆盖主角改名 */
    const characterNames: Record<string, string> = {}
    if (finalWorld.protagonist.name !== fallbackAvatarName) {
      characterNames[`avatar:${account.username === 'ken' ? theme.fallbackAvatarId : 'pangda'}`] = finalWorld.protagonist.name
      characterNames[`speaker:${fallbackAvatarName}`] = finalWorld.protagonist.name
    }
    companionSpeakers.forEach((speaker, index) => {
      const custom = finalWorld.companions[index]?.name
      if (custom && custom !== speaker.name) characterNames[`speaker:${speaker.name}`] = custom
    })
    const profile = {
      childName: displayName,
      favorites: [...finalWorld.world.favoriteElements, finalWorld.world.customPrompt].filter(Boolean).join('、'),
      storyPackId: onboardingPackId,
      storyline,
      characterNames,
      goal: { weeklySessions, dailyMinutes },
      onboarded: true,
      ageGroup,
      skillStage,
      // 世界场景已有发布素材；自定义角色的生成/审批状态由角色服务独立持有。
      world: { ...finalWorld, status: 'ready' as const },
    }
    const next = updateAccount(account.username, (current) => ({ ...current, displayName: `${displayName}的练琴王国`, profile }))
    // 引导礼包:把 fallback 主角直接放进装扮盒并换上,舞台背景同步切换
    const selectedAvatarId = account.username === 'ken' ? theme.fallbackAvatarId : 'pangda'
    const selectedStageId = account.username === 'ken' ? theme.fallbackStageId : (DEFAULT_THEME_STAGE[themeId] ?? 'scene-musicroom')
    const inventoryId = avatarInventoryId(selectedAvatarId)
    const inventory = progress.inventory.includes(inventoryId) ? progress.inventory : [...progress.inventory, inventoryId]
    update({ ...progress, inventory, avatarId: selectedAvatarId, stageBgId: selectedStageId })
    if (next) onDone(next)
  }
  /* 顶部「跳过」:前两步允许跳过可选填写(姓名缺省「练习者」、世界缺省当前主题),
     第三、四步涉及角色档案与生效确认,必须显式操作,不提供跳过。 */
  const skipStep = () => {
    if (step === 1) setStep(2)
    else if (step === 2 && worldReady) {
      if (!protagonistName) setProtagonistName(fallbackAvatarName)
      setStep(3)
    }
  }
  const leaveForLater = () => {
    onSkip?.()
  }
  /* 世界卡(主世界大卡与「更多世界」小卡共用):缩略图 + 名称/单选圈 + 描述 + 主题色 + 选中勾;
     尺寸差异全部走 CSS(.ob-packs-main / .ob-packs-more 与媒体查询),DOM 结构一致。 */
  const renderWorldPack = (item: WorldTheme) => {
    const selected = themeId === item.id
    return <button type="button" key={item.id} className={`onboarding-pack ${selected ? 'selected' : ''}`} onClick={() => { setThemeId(item.id); setPrimaryColor(''); setSecondaryColor('') }} aria-pressed={selected}>
      <SceneImg theme={item} variant="thumbnail" alt={`${item.name}风格场景`} />
      <span className="ob-pack-line">
        <span className="ob-pack-name">{item.name}</span>
        <i className="ob-pack-radio" aria-hidden="true" />
      </span>
      <span className="ob-pack-desc">{OB_THEME_BLURBS[item.id] ?? item.elements.join('、')}</span>
      <span className="ob-pack-meta"><i className="ob-pack-color" style={{ background: item.primaryColor }} aria-hidden="true" />主题色</span>
      {selected && <span className="ob-pack-check"><Check size={13} strokeWidth={3.2} aria-hidden="true" /></span>}
    </button>
  }
  return <main className={`view-onboarding page onboarding-page${account.username === 'ken' ? ' ob-theme-queen' : ''}`}>
    <div className={`ob-shell ob-step-${step}`}>
      <div className="sr-only" role="status" aria-live="polite">第 {step} 步，共 4 步：{OB_STEP_TITLES[step - 1]}</div>
      <header className="ob-top">
        {/* 品牌块(纯装饰,使用纯矢量吉祥物吉他 Logo);第一步时顶部不再放返回(卡内有「换个账号登录」) */}
        <div className="ob-brand" aria-hidden="true">
          <span className="ob-brand-mark"><BrandLogo size={36} showWordmark={false} /></span>
          <span className="ob-brand-name">练吉他<small>让音乐陪伴每一个喜欢的你</small></span>
        </div>
        <button type="button" className="ob-back" onClick={() => (step > 1 ? setStep(step - 1) : onLogout())}><ChevronLeft size={17} aria-hidden="true" />返回</button>
        <div className="ob-steps" aria-label={`第 ${step} 步，共 4 步`}>
          {OB_STEP_TITLES.flatMap((title, index) => {
            const n = index + 1
            const item = <div key={n} className={`ob-step${step > n ? ' done' : ''}${step === n ? ' active' : ''}`} aria-current={step === n ? 'step' : undefined}>
              <span className="ob-step-dot">{step > n ? <Check size={13} aria-hidden="true" /> : n}</span>
              <span className="ob-step-name">{title}</span>
            </div>
            return n === 1 ? [item] : [<span key={`line-${n}`} className={`ob-step-line${step >= n ? ' done' : ''}`} aria-hidden="true" />, item]
          })}
        </div>
        <p className="sr-only" role="status" aria-label="引导进度" aria-live="polite">第 {step} 步，共 4 步：{OB_STEP_TITLES[step - 1]}</p>
        <div className="ob-top-side">
          <span className="ob-count">{step} / 4</span>
          {step <= 2 && <button type="button" className="ob-skip" disabled={step === 2 && !worldReady} onClick={skipStep}>跳过</button>}
          {onSkip && <button type="button" className="ob-skip ob-skip-later" onClick={leaveForLater}>稍后设置</button>}
        </div>
      </header>
      <div className="ob-journey-map" aria-hidden="true">
        <svg className="ob-journey-svg" viewBox="0 0 600 44" preserveAspectRatio="none">
          <path
            className="ob-journey-track"
            d="M 48 24 C 125 6, 175 40, 224 22 C 275 4, 325 40, 376 22 C 428 4, 480 38, 552 22"
          />
          <path
            className="ob-journey-fill"
            d="M 48 24 C 125 6, 175 40, 224 22 C 275 4, 325 40, 376 22 C 428 4, 480 38, 552 22"
            pathLength={100}
            strokeDasharray={100}
            strokeDashoffset={100 - Math.round(((step - 1) / 3) * 100)}
          />
        </svg>
        <div className="ob-journey-nodes">
          {OB_ISLAND_STATIONS.map((station) => {
            const isDone = step > station.step
            const isActive = step === station.step
            return (
              <div key={station.step} className={`ob-journey-node${isDone ? ' is-done' : ''}${isActive ? ' is-active' : ''}`}>
                <span className="ob-journey-medallion">
                  {isDone ? <Check size={16} strokeWidth={3.2} /> : <ObStationSvg step={station.step} />}
                  {isActive && <span className="ob-journey-note">♪</span>}
                </span>
                <span className="ob-journey-label">{station.label}</span>
              </div>
            )
          })}
        </div>
      </div>
      <div className="ob-main">
        <aside className="ob-art" aria-hidden="true">
          {OB_ART_CAPTIONS[step] && <p className="ob-art-caption"><b>{OB_ART_CAPTIONS[step].title}</b><span>{OB_ART_CAPTIONS[step].sub(fallbackAvatarName)}</span></p>}
          <div className="ob-art-frame">
            <SceneImg theme={theme} className="ob-art-scene" alt="" />
            <img className="ob-art-avatar" src={fallbackAvatarAsset} alt="" />
            <i className="ob-art-star s1" />
            <i className="ob-art-star s2" />
          </div>
        </aside>
        <section className="sd-panel onboarding-card ob-card">
          {step === 1 && <>
            <GuideLine role="encourage" packId={onboardingPackId} className="ob-guide">欢迎来到练吉他，先让我们认识你吧——只需四小步。</GuideLine>
            <h1>认识你</h1>
            <p className="ob-sub">{OB_STEP_SUBS[1]}</p>
            <div className="ob-rows">
              <div className="ob-row">
                <span className="ob-row-icon tint-peach"><User size={20} /></span>
                <div className="ob-row-main">
                  <label className="onboarding-field has-count"><span>你叫什么名字？（昵称也可以）</span><input aria-label="姓名或昵称" value={childName} onChange={(event) => setChildName(stripUnsafe(event.target.value))} maxLength={12} placeholder="例如：一一" autoFocus /><span className="ob-field-count" aria-hidden="true">{childName.length}/12</span></label>
                  <small className="ob-row-hint">这是你在练吉他的名字，后续可以随时修改哦～</small>
                </div>
              </div>
              <div className="ob-row">
                <span className="ob-row-icon tint-pink"><Cake size={20} /></span>
                <div className="ob-row-main">
                  <p className="onboarding-label">你的年龄段：</p>
                  <div className="onboarding-choice-row" role="radiogroup" aria-label="年龄段">
                    {AGE_GROUPS.map((group) => <button type="button" key={group} className={ageGroup === group ? 'selected' : ''} onClick={() => setAgeGroup(group)}>{group}</button>)}
                  </div>
                </div>
              </div>
              <div className="ob-row">
                <span className="ob-row-icon tint-lavender"><Guitar size={20} /></span>
                <div className="ob-row-main">
                  <p className="onboarding-label">你现在练琴到哪个阶段啦？</p>
                  <div className="onboarding-choice-row" role="radiogroup" aria-label="当前练琴阶段">
                    {SKILL_STAGES.map((stage) => <button type="button" key={stage} className={skillStage === stage ? 'selected' : ''} onClick={() => setSkillStage(stage)}>{stage}</button>)}
                  </div>
                </div>
              </div>
              <div className="ob-row">
                <span className="ob-row-icon tint-mint"><CalendarDays size={20} /></span>
                <div className="ob-row-main">
                  <p className="onboarding-label">每周练习目标：</p>
                  <div className="onboarding-choice-row" role="radiogroup" aria-label="每周练习次数">
                    {WEEKLY_SESSION_OPTIONS.map((count) => <button type="button" key={count} className={weeklySessions === count ? 'selected' : ''} onClick={() => setWeeklySessions(count)}>{count} 次</button>)}
                  </div>
                </div>
              </div>
              <div className="ob-row">
                <span className="ob-row-icon tint-blue"><Clock size={20} /></span>
                <div className="ob-row-main">
                  <p className="onboarding-label">每天练习目标：</p>
                  <div className="onboarding-choice-row ob-goal-grid" role="radiogroup" aria-label="每日练习目标">
                    {DAILY_GOAL_OPTIONS.map((minutes) => {
                      const meta = OB_GOAL_META[minutes] ?? { icon: '🎸', tag: '坚持练习' }
                      return (
                        <button
                          type="button"
                          key={minutes}
                          className={`ob-goal-tile${dailyMinutes === minutes ? ' selected' : ''}`}
                          onClick={() => { dailyGoalEdited.current = true; setDailyMinutes(minutes) }}
                        >
                          <span className="ob-goal-emoji" aria-hidden="true">{meta.icon}</span>
                          <span className="ob-goal-num">{minutes} 分钟</span>
                          <small className="ob-goal-tag" aria-hidden="true">{meta.tag}</small>
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            </div>
            {!infoReady && <p className="onboarding-hint is-required" role="status" aria-live="polite"><span aria-hidden="true">↑ </span>先在上面的输入框里填好昵称（必填），「下一步」才会亮起来。</p>}
            <div className="onboarding-actions"><button type="button" className="primary" disabled={!infoReady} onClick={() => setStep(2)}>下一步<ArrowRight size={17} aria-hidden="true" /></button></div>
            <button type="button" className="text-button ob-switch-account" onClick={onLogout}>换个账号登录</button>
          </>}
          {step === 2 && <>
            <GuideLine role="gentle" packId={onboardingPackId} className="ob-guide">想住进哪个故事世界呢？挑一个最喜欢的，再告诉我你喜欢的颜色和元素。</GuideLine>
            <h1>选择一个属于你的音乐世界</h1>
            <p className="ob-sub">{OB_STEP_SUBS[2]}</p>
            <div className="ob-worlds">
              {/* 手机端当前选中世界的整宽大卡(已选择徽章 + 名称/描述压图,参考女王手机版-03);
                  图与网格世界卡同用横幅卡图(thumbnail);桌面/平板由 CSS 隐藏,选中态改由卡面橙边 + 角标表达 */}
              <div className="ob-world-hero">
                <SceneImg theme={theme} variant="thumbnail" className="ob-world-hero-img" alt="" />
                <span className="ob-world-hero-badge"><Check size={13} strokeWidth={3.2} aria-hidden="true" />已选择</span>
                <p className="ob-world-hero-text"><b>{worldName}</b><span>{OB_THEME_BLURBS[theme.id] ?? theme.elements.join('、')}</span></p>
              </div>
              {/* 三张主世界大卡(guitar-theme 素材,桌面横排大图;手机端为双列小卡,选中的那张让位给上方大卡) */}
              <div className="onboarding-packs ob-packs-main">
                {WORLD_THEMES.filter((item) => OB_MAIN_THEME_IDS.has(item.id)).map(renderWorldPack)}
              </div>
              {/* 其余世界进「更多世界」次级区;自定义世界行卡也收在这里 */}
              <section className="ob-worlds-more" aria-label="更多世界">
                <p className="ob-worlds-more-title">更多世界</p>
                <div className="onboarding-packs ob-packs-more">
                  {WORLD_THEMES.filter((item) => !OB_MAIN_THEME_IDS.has(item.id) && item.id !== 'custom-world').map(renderWorldPack)}
                </div>
                {/* 自定义世界:全宽行卡(参考手机版「自定义世界 >」入口行),选中后展开命名输入 */}
                {WORLD_THEMES.filter((item) => item.id === 'custom-world').map((item) => <button type="button" key={item.id} className={`onboarding-pack ob-pack-custom ${themeId === item.id ? 'selected' : ''}`} onClick={() => { setThemeId(item.id); setPrimaryColor(''); setSecondaryColor('') }} aria-pressed={themeId === item.id}>
                  <span className="ob-pack-custom-icon" aria-hidden="true"><Plus size={20} /></span>
                  <span className="ob-pack-custom-text"><b>{item.name}</b><small>{OB_THEME_BLURBS[item.id] ?? item.elements.join('、')}</small></span>
                  {themeId === item.id
                    ? <span className="ob-pack-check"><Check size={13} strokeWidth={3.2} aria-hidden="true" /></span>
                    : <ChevronRight size={18} className="ob-pack-custom-arrow" aria-hidden="true" />}
                </button>)}
                {themeId === 'custom-world' && <label className="onboarding-field"><span>给你的世界起个名字</span><input aria-label="世界名字" value={customThemeName} onChange={(event) => setCustomThemeName(stripUnsafe(event.target.value))} maxLength={12} placeholder="例如：糖果星云" /></label>}
              </section>
            </div>
            {/* 大卡下方双面板(参考「练吉他-引导选择世界-桌面」底栏):故事主线 + 主题颜色自定义 */}
            <div className="ob-world-panels">
              <section className="ob-panel ob-storyline-panel">
                <p className="ob-panel-title">
                  <span className="ob-row-icon tint-lavender"><Pencil size={20} /></span>
                  我的世界故事主线
                  <span className="ob-panel-hint" role="img" aria-label="不写也可以：会按你选择的世界、颜色和伙伴自动生成一条故事主线" title="不写也可以：会按你选择的世界、颜色和伙伴自动生成一条故事主线">?</span>
                </p>
                <div className="ob-storyline-box">
                  <textarea aria-label="我的世界故事主线" rows={3} value={customStoryline} onChange={(event) => setCustomStoryline(stripUnsafe(event.target.value))} maxLength={50} placeholder="写下你想在这个世界发生的故事吧…" />
                  <span className="ob-storyline-count" aria-hidden="true">{customStoryline.length}/50</span>
                </div>
              </section>
              <section className="ob-panel ob-color-panel">
                <p className="ob-panel-title">
                  <span className="ob-row-icon tint-lavender"><Palette size={20} /></span>
                  主题颜色自定义
                </p>
                <p className="ob-panel-sub">选择一个喜欢的主题色，让你的世界更有个性</p>
                <div className="onboarding-choice-row ob-color-swatches" role="radiogroup" aria-label="世界主色">
                  {ONBOARDING_COLOR_SWATCHES.map((color) => <button type="button" key={color} aria-label={`主色 ${color}`} className={`onboarding-color ${(primaryColor || theme.primaryColor) === color ? 'selected' : ''}`} style={{ background: color }} onClick={() => setPrimaryColor(color)} />)}
                </div>
              </section>
            </div>
            {/* 次级定制区:次色/喜欢的元素/自定义关键词收进折叠区,保持主视觉与原型一致 */}
            <details className="ob-extra">
              <summary><Sparkles size={15} aria-hidden="true" />更多定制（次色、喜欢的元素与关键词）<ChevronRight size={15} className="ob-extra-arrow" aria-hidden="true" /></summary>
              <div className="ob-rows ob-extra-rows">
                <div className="ob-row">
                  <span className="ob-row-icon tint-pink"><Sparkles size={20} /></span>
                  <div className="ob-row-main">
                    <p className="onboarding-label">世界的次色：</p>
                    <div className="onboarding-choice-row" role="radiogroup" aria-label="世界次色">
                      {ONBOARDING_COLOR_SWATCHES.map((color) => <button type="button" key={color} aria-label={`次色 ${color}`} className={`onboarding-color ${(secondaryColor || theme.secondaryColor) === color ? 'selected' : ''}`} style={{ background: color }} onClick={() => setSecondaryColor(color)} />)}
                    </div>
                  </div>
                </div>
                <div className="ob-row">
                  <span className="ob-row-icon tint-lavender"><Heart size={20} /></span>
                  <div className="ob-row-main">
                    <p className="onboarding-label">喜欢的元素（最多选 4 个）：</p>
                    <div className="onboarding-choice-row" role="group" aria-label="喜欢的元素">
                      {FAVORITE_ELEMENT_OPTIONS.map((element) => <button type="button" key={element} className={elements.includes(element) ? 'selected' : ''} aria-pressed={elements.includes(element)} onClick={() => setElements((current) => current.includes(element) ? current.filter((item) => item !== element) : current.length >= 4 ? current : [...current, element])}>{element}</button>)}
                    </div>
                  </div>
                </div>
                <div className="ob-row">
                  <span className="ob-row-icon tint-blue"><Pencil size={20} /></span>
                  <div className="ob-row-main">
                    <label className="onboarding-field"><span>自定义关键词（可选，120 字以内）</span><textarea aria-label="自定义关键词" rows={2} value={customPrompt} onChange={(event) => setCustomPrompt(stripUnsafe(event.target.value))} maxLength={120} placeholder="我喜欢蓝色、星星、猫咪、海边和温柔的音乐" /></label>
                  </div>
                </div>
              </div>
            </details>
            <div className="onboarding-actions"><button type="button" className="quiet" onClick={() => setStep(1)}>上一步</button><button type="button" className="primary" disabled={!worldReady} onClick={() => { if (!protagonistName) setProtagonistName(fallbackAvatarName); setStep(3) }}>下一步<ArrowRight size={17} aria-hidden="true" /></button></div>
          </>}
          {step === 3 && <>
            <GuideLine role="coach" packId={onboardingPackId} className="ob-guide">默认小队已经集合好啦！你可以直接出发，也可以改名字、性格和外形，生成专属角色后再确认。</GuideLine>
            <h1>创建角色</h1>
            <p className="ob-sub">{OB_STEP_SUBS[3]}</p>
            {usingDefaultTeam && <p className="onboarding-hint ob-default-team-note"><Check size={15} aria-hidden="true" />胖哒、墨墨、栗栗、阿橘、阿蒙、奇奇已就位；直接继续不会产生图片生成任务。</p>}
            <div className="ob-prot-card">
              <span className="ob-prot-badge" aria-hidden="true">主角</span>
              <div className="onboarding-avatar-row">
                <img src={fallbackAvatarAsset} alt={`${fallbackAvatarName}主角形象候选`} />
                <div className="onboarding-rename">
                  <label className="onboarding-field"><span>主角名字</span><input aria-label="主角名字" value={protagonistName} onFocus={(event) => event.currentTarget.select()} onChange={(event) => setProtagonistName(stripUnsafe(event.target.value))} maxLength={12} /></label>
                </div>
              </div>
              <p className="onboarding-label">主角性格：</p>
              <div className="onboarding-choice-row" role="radiogroup" aria-label="主角性格">
                {[...PERSONALITY_OPTIONS, '自定义'].map((item) => <button type="button" key={item} className={personality === item ? 'selected' : ''} onClick={() => setPersonality(item)}>{item}</button>)}
              </div>
              {personality === '自定义' && <label className="onboarding-field"><span>自己写一种性格</span><input aria-label="自定义性格" value={customPersonality} onChange={(event) => setCustomPersonality(stripUnsafe(event.target.value))} maxLength={12} placeholder="例如：慢热但坚定" /></label>}
              <label className="onboarding-field ob-appearance-slot"><span>外形偏好（可选）</span><input aria-label="外形偏好" value={appearance} onChange={(event) => setAppearance(stripUnsafe(event.target.value))} maxLength={60} placeholder="例如：喜欢披风、星星发卡" /></label>
            </div>
            <div className="ob-row">
              <span className="ob-row-icon tint-pink"><Users size={20} /></span>
              <div className="ob-row-main">
                <p className="onboarding-label">叫上几个好伙伴：</p>
                <div className="onboarding-choice-row" role="radiogroup" aria-label="配角数量">
                  {[2, 3, 4, 5].map((count) => <button type="button" key={count} className={companionCount === count ? 'selected' : ''} onClick={() => setCompanionCount(count)}>{count} 个</button>)}
                </div>
              </div>
            </div>
            <div className="onboarding-companions ob-band-grid" aria-label="伙伴设置">
              {activeCompanions.map((companion, index) => <div key={index} className="onboarding-companion-fields">
                <div className="ob-companion-card-top">
                  <img className="ob-companion-avatar" src={companionSpeakers[index % Math.max(1, companionSpeakers.length)]?.asset ?? fallbackAvatarAsset} alt="" aria-hidden="true" />
                  <span className="ob-companion-slot-tag" aria-hidden="true">乐队伙伴 #{index + 1}</span>
                </div>
                <label className="onboarding-field">
                  <span>伙伴 {index + 1} 的名字</span>
                  <input
                    aria-label={`伙伴${index + 1}的名字`}
                    value={companion.name}
                    onFocus={(event) => {
                      event.currentTarget.select()
                      pendingReplaceCompanionRef.current[index] = usingDefaultTeam && companion.name === defaultCompanionNames[index]
                    }}
                    onBlur={() => { pendingReplaceCompanionRef.current[index] = false }}
                    onChange={(event) => {
                      const raw = stripUnsafe(event.target.value)
                      const defaultName = defaultCompanionNames[index] ?? ''
                      const shouldStripPrefix = pendingReplaceCompanionRef.current[index]
                        && defaultName.length > 0
                        && raw.length > defaultName.length
                        && raw.startsWith(defaultName)
                      pendingReplaceCompanionRef.current[index] = false
                      const nextName = shouldStripPrefix ? raw.slice(defaultName.length) : raw
                      setCompanions((list) => list.map((item, itemIndex) => itemIndex === index ? { ...item, name: nextName } : item))
                    }}
                    maxLength={12}
                    placeholder="例如：团团"
                  />
                </label>
                <label className="onboarding-field"><span>伙伴 {index + 1} 的性格</span><input aria-label={`伙伴${index + 1}的性格`} value={companion.personality} onChange={(event) => setCompanions((list) => list.map((item, itemIndex) => itemIndex === index ? { ...item, personality: stripUnsafe(event.target.value) } : item))} maxLength={12} placeholder="例如：活泼" /></label>
              </div>)}
            </div>
            {hasCustomCharacters && <div className="ob-character-prompts" aria-describedby="ob-prompt-recovery">
              <p className="onboarding-label">确认角色提示词（可编辑）</p>
              {characterDrafts.map((draft) => <label key={draft.key} className="onboarding-field">
                <span>{draft.input.name}的角色提示词</span>
                <textarea
                  aria-label={`${draft.input.name}的角色提示词`}
                  rows={5}
                  value={promptEdits[draft.key] ?? draft.prompt}
                  onChange={(event) => setPromptEdits((current) => ({ ...current, [draft.key]: event.target.value }))}
                  maxLength={1000}
                />
              </label>)}
            </div>}
            {characterError && <p className="ob-character-error" role="alert" aria-live="assertive">{characterError}；你可以保留默认形象，或修正描述后重新生成。</p>}
            <div className="onboarding-actions"><button type="button" className="quiet" onClick={() => setStep(2)}>上一步</button><button type="button" className="primary" disabled={!charactersReady || !promptReady || characterBusy} aria-busy={characterBusy} onClick={() => void generateWorld()}><Sparkles size={16} aria-hidden="true" />{characterBusy ? '正在准备…' : hasCustomCharacters ? '确认提示词并生成' : '确认描述并生成'}</button></div>
            {!charactersReady && <p className="onboarding-hint" role="status" aria-live="polite">主角名字、性格和每个伙伴的名字都要写好哦。</p>}
            {charactersReady && !promptReady && <p className="onboarding-hint">每条角色提示词至少写 10 个字哦。</p>}
            {charactersReady && promptReady && <p className="onboarding-hint ob-hint-stage" id="ob-prompt-recovery" aria-live="polite">先确认描述，生成后还能预览效果；如果生成失败，会保留默认形象，你可以稍后重试，不会丢失这次填写。</p>}
          </>}
          {step === 4 && <>
            <GuideLine role="funny" packId={onboardingPackId} className="ob-guide">当当当当——{worldName}建成啦！看看你的主角和伙伴们，满意就出发吧！</GuideLine>
            <h1>确认我的世界</h1>
            <p className="ob-sub">{OB_STEP_SUBS[4]}</p>
            <div className="onboarding-story">
              <div className="ob-scene-wrap">
                <SceneImg theme={theme} className="onboarding-scene" alt={`${worldName}世界场景`} />
                <p className="ob-scene-caption" aria-hidden="true"><b>在{worldName}</b><span>和伙伴们一起，用琴声点亮每一天～</span></p>
              </div>
              <div className="ob-world-card ob-stage-pass">
                <div className="ob-pass-banner" aria-hidden="true"><Guitar size={14} aria-hidden="true" /><span>专属乐队登台通行证 · VIP STAGE PASS</span></div>
                <div className="ob-world-head"><b>{worldName}</b><span className="ob-world-badge"><Star size={12} fill="currentColor" aria-hidden="true" />我的世界</span></div>
                <div className="onboarding-avatar-row">
                  <span className="ob-avatar-wrap">
                    <img src={approvedCharacterImage('protagonist', fallbackAvatarAsset)} alt={`${world?.protagonist.name ?? protagonistName}主角形象`} />
                    <i className="ob-prot-crown" aria-hidden="true"><Crown size={11} fill="currentColor" /></i>
                  </span>
                  <div className="onboarding-rename">
                    <b>{world?.protagonist.name ?? protagonistName}</b>
                    <small>{world?.protagonist.personality ?? personalityFinal}</small>
                  </div>
                </div>
              </div>
              {(world?.companions.length ?? 0) > 0 && <div className="ob-squad-head"><b>你的练琴小队</b><span>{(world?.companions.length ?? 0) + 1} 位伙伴已就位</span></div>}
              {(world?.companions.length ?? 0) > 0 && <div className="onboarding-companions">
                {world!.companions.map((companion, index) => {
                  const fallbackAsset = companionSpeakers[index % Math.max(1, companionSpeakers.length)]?.asset ?? fallbackAvatarAsset
                  return <label key={companion.id} className="onboarding-companion">
                    <img src={approvedCharacterImage(`companion-${index}`, fallbackAsset)} alt={`${companion.name}伙伴形象`} />
                    <span>{companion.name}<small>{companion.personality}</small></span>
                  </label>
                })}
              </div>}
              {world && <div className="ob-story-block">
                <p className="ob-story-title"><Pencil size={14} aria-hidden="true" />故事简介</p>
                <p className="ob-story-text">{buildStoryline(world, displayName)}</p>
                <p className="ob-theme-colors">主题色
                  <i style={{ background: world.world.primaryColor }} aria-label={`主色 ${world.world.primaryColor}`} />
                  <i style={{ background: world.world.secondaryColor }} aria-label={`次色 ${world.world.secondaryColor}`} />
                </p>
              </div>}
              {generatedCharacters.length > 0 && <section className="ob-character-generation" aria-label="专属角色生成状态" aria-live="polite">
                <div className="ob-character-generation-head">
                  <div><b>专属角色形象</b><small>生成失败或还没批准时，继续使用默认形象。</small></div>
                  <button type="button" className="quiet" disabled={characterBusy} onClick={() => void refreshCharacterStatus()}>刷新生成状态</button>
                </div>
                {generatedCharacters.map((character) => {
                  const draft = characterDrafts.find((item) => createdCharacterIds.current[item.key] === character.id)
                  const pendingUrl = character.pendingAsset?.assetPath || character.status === 'generating'
                    ? pendingImageUrl(character)
                    : null
                  const generationStatus = character.generation?.status
                  const generating = GENERATING_CHARACTER_STATES.has(generationStatus ?? '')
                  const failed = generationStatus === 'failed' || character.status === 'failed'
                  const canRegenerate = failed || (!pendingUrl && character.status === 'fallback')
                  const placed = !draft || (draft.role === 'protagonist'
                    ? character.stageStatus === 'protagonist'
                    : character.stageStatus === 'companion')
                  const approvedNeedsPlacement = Boolean(draft && character.approvedAsset?.assetPath && !pendingUrl && !placed)
                  return <article key={character.id} className="ob-character-generation-card">
                    <div className="ob-character-generation-copy">
                      <b>{character.name}</b>
                      {generating && <span>正在生成，请稍候…</span>}
                      {failed && <><span className="is-error">生成失败，可重试</span><small>默认形象仍保留，不会影响继续练习。</small></>}
                      {pendingUrl && <span>新形象已生成，确认后才会替换默认形象。</span>}
                      {characterNotices[character.id] && <span className="is-success" role="status" aria-live="polite">{characterNotices[character.id]}</span>}
                    </div>
                    {pendingUrl && <img src={pendingUrl} alt={`${character.name}的新形象预览`} />}
                    <div className="ob-character-generation-actions">
                      {canRegenerate && <button type="button" className="quiet" disabled={characterBusy} onClick={() => void mutateCharacter(character, () => regenerateCharacter(character.id))}>重新生成</button>}
                      {pendingUrl && <>
                        <button type="button" className="quiet" disabled={characterBusy} onClick={() => void mutateCharacter(character, () => rejectCharacterAsset(character.id), '已保留默认形象，可重新生成')}>暂不使用</button>
                        <button type="button" className="primary" disabled={characterBusy || !draft} onClick={() => draft && void approveAndPlaceCharacter(character, draft.role)}>{draft?.role === 'protagonist' ? '使用这个形象并替换主角' : '使用这个形象并加入伙伴'}</button>
                      </>}
                      {approvedNeedsPlacement && <button type="button" className="primary" disabled={characterBusy} onClick={() => void placeApprovedCharacter(character, draft!.role)}>{draft!.role === 'protagonist' ? '重试设为主角' : '重试加入伙伴'}</button>}
                    </div>
                  </article>
                })}
              </section>}
              {characterError && <p className="ob-character-error" role="alert" aria-live="assertive">{characterError}；可以先进入世界，稍后从角色管理重试。</p>}
              <ul className="onboarding-summary">
                <li>你的名字：<b>{displayName}</b></li>
                <li>世界：<b>{worldName}</b></li>
                <li>每周练习目标：<b>{weeklySessions} 次 · 每次 {dailyMinutes} 分钟</b></li>
              </ul>
            </div>
            <div className="onboarding-actions"><button type="button" className="quiet" onClick={() => setStep(3)}>返回修改</button><button type="button" className="primary ob-enter-world-btn" onClick={finish}>进入我的世界<ArrowRight size={17} aria-hidden="true" /></button></div>
            <p className="onboarding-hint ob-hint-stage">点击「进入我的世界」后，你的角色和世界才会正式生效哦。</p>
          </>}
        </section>
      </div>
    </div>
  </main>
}

/* ── 曲谱门槛:学员账号没有曲谱时的引导页——先上传第一张曲谱,或用内置示例谱开始。
   上传走的仍是「曲谱」页的完整识谱确认流程,确认后进入正式界面。 ── */

export function OnboardingReminder({ onResume }: { onResume: () => void }) {
  return <aside className="onboarding-reminder sd-panel" role="status">
    <div>
      <b>练琴世界还没设置好</b>
      <span>你已经可以开始练习，之后随时补充昵称、主题和伙伴。</span>
    </div>
    <button type="button" className="sd-btn sd-btn-quiet" onClick={onResume}>继续完成引导</button>
  </aside>
}

export function ScoreGate({ onReady, onLogout }: { onReady: () => void; onLogout: () => void }) {
  const [busy, setBusy] = useState(false)
  const useBuiltin = async () => {
    if (busy) return
    setBusy(true)
    await seedExampleScoreIfNeeded(currentSessionUsername())
    onReady()
  }
  return <div className="view-score-gate score-gate">
    <div className="score-gate-banner sd-panel">
      <GuideLine role="coach">先上传一张你正在练的曲谱照片，我们就可以开始啦！没有照片的话，也可以先用内置的《欢乐颂》示例谱。</GuideLine>
      <div className="score-gate-actions">
        <button type="button" className="quiet" disabled={busy} onClick={() => void useBuiltin()}>{busy ? '正在打开《欢乐颂》…' : '先用《欢乐颂》示例谱开始'}</button>
        <button type="button" className="text-button" onClick={onLogout}>换个账号登录</button>
      </div>
    </div>
    <ScoreUploadPage onPractice={onReady} />
  </div>
}

/* ── 后台管理(P2):独立 /admin 工作台(AdminApp.tsx,pathname 分流+延迟加载),
   学员端只保留设置页入口与旧 #admin 跳转,不再渲染内嵌后台页。 ── */
