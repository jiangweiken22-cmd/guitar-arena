/**
 * 创建角色向导(计划 §4 自定义角色流程;特性开关 character-roster-v2)。
 *
 * 多步流转:名称 → 动物/人物类型 → 性格 → 服装 → 主色+辅助色 → 喜欢的吉他元素
 *   → 额外要求 → 系统提示词预览(可编辑) → 确认生成。
 *
 * 强制规则落点:
 * - 未点击「确认生成」不调用任何生成接口(提示词确认是唯一入队入口);
 * - 提示词由系统按选择生成(与服务端 buildCustomCharacterPrompt 同公式),可编辑;
 * - 预览步明确提示「将生成原创角色 / 不会复制受版权保护角色 / 图片中的文字由应用后期排版」;
 * - 退出时若信息已填完整则自动保存草稿(POST /draft,不创建生成任务);
 * - 确认后 fallback 角色先显示,素材由生成队列完成后替换(不伪造成功)。
 */

import { useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Sparkles } from 'lucide-react'

import { AppDialog } from '../AppDialog'
import { ApiError } from '../../lib/api/client'
import {
  buildCharacterPromptPreview,
  confirmCharacterGeneration,
  createCharacterDraft,
  type CharacterDraftInput,
  type CharacterView,
} from '../../lib/api/characters'
import { randomId } from '../../lib/randomId'

export type CharacterWizardOutcome =
  | { type: 'cancelled' }
  | { type: 'draft-saved'; character: CharacterView }
  | { type: 'created'; character: CharacterView }

type CharacterWizardProps = {
  onClose: (outcome: CharacterWizardOutcome) => void
}

const STEP_TITLES = ['名字', '类型', '性格', '服装', '颜色', '吉他元素', '额外要求', '确认生成'] as const

const SPECIES_PRESETS = ['大熊猫', '小熊', '小狐狸', '小兔子', '小青蛙', '小浣熊', '小猫', '小女孩', '小男孩']
const PERSONALITY_PRESETS = ['温柔耐心', '热血小教练', '活力催练官', '好奇好学', '调皮幽默', '傲娇摇滚']
const CLOTHING_PRESETS = ['连帽卫衣', '运动外套', '背带裤', '小裙子', '棒球夹克', '小围裙']
/* 导出给角色编辑弹层(CharacterGrid)复用:同一套预设,创建与编辑口径一致 */
export const COLOR_PRESETS = ['#F3B73F', '#30B879', '#5B67D8', '#E16A55', '#55A6D9', '#F08A3C', '#9B7ED9', '#F6C9D8']
export const ELEMENT_PRESETS = ['木吉他', '电吉他', '尤克里里', '节拍器', '音符', '吉他拨片', '琴弦', '舞台灯', '星星', '打卡日历']

const MAX_COLORS = 6
const MAX_ELEMENTS = 8
const MIN_PROMPT_LENGTH = 10

type DraftFields = {
  name: string
  speciesOrType: string
  personality: string
  clothing: string
  colorPalette: string[]
  favoriteElements: string[]
  extraRequest: string
}

const EMPTY_FIELDS: DraftFields = {
  name: '',
  speciesOrType: '',
  personality: '',
  clothing: '',
  colorPalette: [],
  favoriteElements: [],
  extraRequest: '',
}

function toDraftInput(fields: DraftFields): CharacterDraftInput {
  return {
    name: fields.name.trim(),
    speciesOrType: fields.speciesOrType.trim(),
    personality: fields.personality.trim(),
    clothing: fields.clothing.trim(),
    colorPalette: fields.colorPalette,
    favoriteElements: fields.favoriteElements,
    extraRequest: fields.extraRequest.trim(),
  }
}

/** 草稿是否完整到可以保存(与服务端 validateDraftInput 同口径)。 */
function draftIsComplete(fields: DraftFields): boolean {
  const input = toDraftInput(fields)
  return (
    input.name.length > 0
    && input.speciesOrType.length > 0
    && input.personality.length > 0
    && input.clothing.length > 0
    && input.colorPalette.length >= 1
    && input.colorPalette.length <= MAX_COLORS
  )
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return '网络好像开小差了，稍后再试一次吧'
}

/** 单项选择 chips + 自由输入组合(类型/性格/服装步共用)。 */
function ChoiceStep({
  legend,
  presets,
  value,
  onChange,
  inputPlaceholder,
}: {
  legend: string
  presets: string[]
  value: string
  onChange: (value: string) => void
  inputPlaceholder: string
}) {
  return (
    <fieldset className="txchars-field">
      <legend className="txchars-legend">{legend}</legend>
      <div className="txchars-chips" role="group" aria-label={`${legend}候选`}>
        {presets.map((preset) => (
          <button
            key={preset}
            type="button"
            className={`txchars-chip${value === preset ? ' is-active' : ''}`}
            aria-pressed={value === preset}
            onClick={() => onChange(preset)}
          >
            {preset}
          </button>
        ))}
      </div>
      <input
        className="txchars-input"
        value={presets.includes(value) ? '' : value}
        placeholder={inputPlaceholder}
        maxLength={24}
        aria-label={`${legend}自定义`}
        onChange={(event) => onChange(event.target.value)}
      />
    </fieldset>
  )
}

export function CharacterWizard({ onClose }: CharacterWizardProps) {
  const [step, setStep] = useState(0)
  const [fields, setFields] = useState<DraftFields>(EMPTY_FIELDS)
  const [prompt, setPrompt] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /* 幂等键:同一份未变的输入重试用同一个键(安全重试);输入变了换新键。
     confirm 键绑定已创建的草稿角色,重试只重发 confirm。 */
  const draftKeyRef = useRef(randomId())
  const draftInputSnapshotRef = useRef<string>('')
  const createdCharacterIdRef = useRef<string | null>(null)
  const confirmKeyRef = useRef(randomId())

  const patch = (part: Partial<DraftFields>) => {
    setFields((current) => ({ ...current, ...part }))
    setError(null)
  }

  const systemPrompt = useMemo(() => buildCharacterPromptPreview(toDraftInput(fields)), [fields])
  const shownPrompt = prompt ?? systemPrompt

  const stepValid = (index: number, current: DraftFields): boolean => {
    switch (index) {
      case 0: return current.name.trim().length > 0
      case 1: return current.speciesOrType.trim().length > 0
      case 2: return current.personality.trim().length > 0
      case 3: return current.clothing.trim().length > 0
      case 4: return current.colorPalette.length >= 1 && current.colorPalette.length <= MAX_COLORS
      case 5: return current.favoriteElements.length <= MAX_ELEMENTS
      case 6: return true
      case 7: return shownPrompt.trim().length >= MIN_PROMPT_LENGTH
      default: return false
    }
  }

  const goNext = () => {
    if (!stepValid(step, fields)) return
    setError(null)
    if (step === 6) setPrompt((current) => current ?? systemPrompt) // 进入预览步时落定系统提示词
    setStep((current) => Math.min(current + 1, STEP_TITLES.length - 1))
  }
  const goBack = () => {
    setError(null)
    setStep((current) => Math.max(current - 1, 0))
  }

  /** 退出:信息完整则自动保存草稿(不创建任务);否则直接关闭。保存失败诚实停留并提示。 */
  const requestClose = async () => {
    if (busy) return
    if (!draftIsComplete(fields) || createdCharacterIdRef.current) {
      onClose({ type: 'cancelled' })
      return
    }
    setBusy(true)
    setError(null)
    try {
      const input = toDraftInput(fields)
      const snapshot = JSON.stringify(input)
      if (snapshot !== draftInputSnapshotRef.current) {
        draftKeyRef.current = randomId()
        draftInputSnapshotRef.current = snapshot
      }
      const { character } = await createCharacterDraft(input, { idempotencyKey: draftKeyRef.current })
      createdCharacterIdRef.current = character.id
      onClose({ type: 'draft-saved', character })
    } catch (saveError) {
      setError(`草稿没有保存成功：${errorMessage(saveError)}`)
      setBusy(false)
    }
  }

  /** 确认生成:先确保草稿已建(幂等),再提交(可能编辑过的)提示词入队。 */
  const confirmAndGenerate = async () => {
    if (busy || !stepValid(7, fields)) return
    setBusy(true)
    setError(null)
    try {
      let characterId = createdCharacterIdRef.current
      if (!characterId) {
        const input = toDraftInput(fields)
        const snapshot = JSON.stringify(input)
        if (snapshot !== draftInputSnapshotRef.current) {
          draftKeyRef.current = randomId()
          draftInputSnapshotRef.current = snapshot
        }
        const { character } = await createCharacterDraft(input, { idempotencyKey: draftKeyRef.current })
        characterId = character.id
        createdCharacterIdRef.current = characterId
      }
      const { character } = await confirmCharacterGeneration(
        characterId,
        { prompt: shownPrompt.trim() },
        { idempotencyKey: confirmKeyRef.current },
      )
      onClose({ type: 'created', character })
    } catch (submitError) {
      setError(errorMessage(submitError))
      setBusy(false)
    }
  }

  const toggleElement = (element: string) => {
    const selected = fields.favoriteElements.includes(element)
    if (!selected && fields.favoriteElements.length >= MAX_ELEMENTS) return
    patch({
      favoriteElements: selected
        ? fields.favoriteElements.filter((item) => item !== element)
        : [...fields.favoriteElements, element],
    })
  }

  const addColor = (color: string) => {
    if (fields.colorPalette.includes(color) || fields.colorPalette.length >= MAX_COLORS) return
    patch({ colorPalette: [...fields.colorPalette, color] })
  }
  const removeColor = (color: string) => {
    patch({ colorPalette: fields.colorPalette.filter((item) => item !== color) })
  }

  const isLastStep = step === STEP_TITLES.length - 1

  return (
    <AppDialog label="创建角色" overlayClassName="txchars-overlay" onClose={() => void requestClose()}>
      <div className="txchars-wizard" onClick={(event) => event.stopPropagation()}>
        <header className="txchars-wizard-head">
          <div className="txchars-wizard-topbar">
            <button type="button" className="txchars-link" onClick={() => void requestClose()} disabled={busy}>
              <ChevronLeft size={16} aria-hidden="true" /> 退出
            </button>
            <span className="txchars-steps-count" aria-hidden="true">{step + 1}/{STEP_TITLES.length}</span>
          </div>
          <ol className="txchars-steps" aria-label="创建进度">
            {STEP_TITLES.map((title, index) => (
              <li key={title} className={index === step ? 'is-active' : index < step ? 'is-done' : ''} aria-current={index === step ? 'step' : undefined}>
                <span className="txchars-step-dot" aria-hidden="true">
                  {index < step ? <Check size={13} /> : index + 1}
                </span>
                <span className="txchars-step-title">{title}</span>
              </li>
            ))}
          </ol>
        </header>

        <div className="txchars-wizard-body">
          {step === 0 && (
            <label className="txchars-field">
              <span className="txchars-legend">给角色起个名字</span>
              <input
                className="txchars-input"
                value={fields.name}
                maxLength={24}
                placeholder="比如:糖糖、小星星"
                aria-label="角色名字"
                onChange={(event) => patch({ name: event.target.value })}
              />
            </label>
          )}

          {step === 1 && (
            <ChoiceStep
              legend="它是哪种小动物或人物?"
              presets={SPECIES_PRESETS}
              value={fields.speciesOrType}
              onChange={(speciesOrType) => patch({ speciesOrType })}
              inputPlaceholder="也可以自己写一种"
            />
          )}

          {step === 2 && (
            <ChoiceStep
              legend="它的性格是?"
              presets={PERSONALITY_PRESETS}
              value={fields.personality}
              onChange={(personality) => patch({ personality })}
              inputPlaceholder="也可以自己写性格"
            />
          )}

          {step === 3 && (
            <ChoiceStep
              legend="它穿什么衣服?"
              presets={CLOTHING_PRESETS}
              value={fields.clothing}
              onChange={(clothing) => patch({ clothing })}
              inputPlaceholder="也可以自己写服装"
            />
          )}

          {step === 4 && (
            <fieldset className="txchars-field">
              <legend className="txchars-legend">选主色和辅助色(1-{MAX_COLORS} 个)</legend>
              <div className="txchars-chips" role="group" aria-label="预设颜色">
                {COLOR_PRESETS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={`txchars-swatch${fields.colorPalette.includes(color) ? ' is-active' : ''}`}
                    style={{ background: color }}
                    aria-label={`选择颜色 ${color}`}
                    aria-pressed={fields.colorPalette.includes(color)}
                    onClick={() => (fields.colorPalette.includes(color) ? removeColor(color) : addColor(color))}
                  />
                ))}
              </div>
              <div className="txchars-row">
                <input
                  type="color"
                  className="txchars-color-input"
                  defaultValue="#F3B73F"
                  aria-label="自定义颜色"
                  onChange={(event) => addColor(event.target.value)}
                />
                <div className="txchars-chosen" aria-label="已选颜色">
                  {fields.colorPalette.length === 0 && <span className="txchars-muted">还没有选颜色</span>}
                  {fields.colorPalette.map((color, index) => (
                    <button
                      key={color}
                      type="button"
                      className="txchars-swatch is-chosen"
                      style={{ background: color }}
                      aria-label={`移除颜色 ${color}`}
                      title={index === 0 ? '主色(点击移除)' : '辅助色(点击移除)'}
                      onClick={() => removeColor(color)}
                    />
                  ))}
                </div>
              </div>
              <p className="txchars-muted">第一个颜色是主色,其余是辅助色;点已选色块可以移除。</p>
            </fieldset>
          )}

          {step === 5 && (
            <fieldset className="txchars-field">
              <legend className="txchars-legend">它喜欢哪些吉他元素?(可多选)</legend>
              <div className="txchars-chips" role="group" aria-label="吉他元素">
                {ELEMENT_PRESETS.map((element) => {
                  const selected = fields.favoriteElements.includes(element)
                  return (
                    <button
                      key={element}
                      type="button"
                      className={`txchars-chip${selected ? ' is-active' : ''}`}
                      aria-pressed={selected}
                      onClick={() => toggleElement(element)}
                    >
                      {element}
                    </button>
                  )
                })}
              </div>
              <p className="txchars-muted">不选也没关系,默认带上木吉他。</p>
            </fieldset>
          )}

          {step === 6 && (
            <label className="txchars-field">
              <span className="txchars-legend">还有别的要求吗?(选填)</span>
              <textarea
                className="txchars-textarea"
                value={fields.extraRequest}
                maxLength={200}
                rows={3}
                placeholder="比如:戴着星星发夹、笑起来有酒窝"
                aria-label="额外要求"
                onChange={(event) => patch({ extraRequest: event.target.value })}
              />
            </label>
          )}

          {step === 7 && (
            <div className="txchars-field">
              <span className="txchars-legend">系统生成的绘画提示词(可以改一改)</span>
              <textarea
                className="txchars-textarea txchars-prompt"
                value={shownPrompt}
                rows={8}
                aria-label="角色提示词"
                onChange={(event) => {
                  setPrompt(event.target.value)
                  setError(null)
                }}
              />
              {shownPrompt.trim().length > 0 && shownPrompt.trim().length < MIN_PROMPT_LENGTH && (
                <p className="txchars-error" role="alert">提示词至少 {MIN_PROMPT_LENGTH} 个字,描述一下角色长什么样吧</p>
              )}
              <ul className="txchars-notes">
                <li>将生成原创角色</li>
                <li>不会复制受版权保护角色</li>
                <li>图片中的文字由应用后期排版</li>
              </ul>
              <p className="txchars-muted">确认后才会开始生成素材;生成期间你也可以继续练琴。</p>
            </div>
          )}
        </div>

        {error && <p className="txchars-error" role="alert">{error}</p>}

        <footer className="txchars-wizard-foot">
          {step > 0 ? (
            <button type="button" className="txchars-btn" onClick={goBack} disabled={busy}>
              <ChevronLeft size={16} aria-hidden="true" /> 上一步
            </button>
          ) : <span />}
          {isLastStep ? (
            <button
              type="button"
              className="txchars-btn txchars-btn-primary"
              onClick={() => void confirmAndGenerate()}
              disabled={busy || !stepValid(7, fields)}
            >
              <Sparkles size={16} aria-hidden="true" /> {busy ? '正在提交…' : '确认描述并生成'}
            </button>
          ) : (
            <button
              type="button"
              className="txchars-btn txchars-btn-primary"
              onClick={goNext}
              disabled={!stepValid(step, fields)}
            >
              下一步 <ChevronRight size={16} aria-hidden="true" />
            </button>
          )}
        </footer>
      </div>
    </AppDialog>
  )
}

export default CharacterWizard
