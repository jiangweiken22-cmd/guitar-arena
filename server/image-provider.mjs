/**
 * 图片供应商链(2026-09-17 调整为 MiniMax 主链,计划 §三.2)。
 *
 * 策略(用户授权 + 计划定稿):
 * - 运行时位图主链固定为 MiniMax 图片 API。Kimi 图片接口不再作为运行时降级，避免
 *   图片权限/模型差异造成供应商漂移；Kimi 仅保留给文字理解与历史 SVG 兼容读取。
 * - 运行时只接受位图。显式 format='svg' 直接拒绝；已有历史 SVG 仍由媒体读取路径提供，
 *   不再生成新的 SVG。
 * - 暂停与额度统一在本入口:generate 开头先 assertAiNotPaused——AI 暂停时不消耗
 *   任何供应商,绝不靠"先试 Kimi 失败"来阻止消费(计划 §三.2.7)。
 * - MiniMax 失败直接返回结构化错误，不伪造备用图片。
 * - 格式如实:MiniMax 输出格式由 provider 根据真实文件头返回，调用方按 result 落库。
 * - 幂等:MiniMax 按 provider+inputHash 预查，同一任务成功过不会重复调用上游。
 */

import path from 'node:path'
import { assertAiNotPaused } from './kimi.mjs'
import { createMinimaxImageProvider } from './minimax-image.mjs'

export const IMAGE_CHAIN_PROVIDER_ID = 'chain'

/** 旧队列错误码兼容导出；运行时单一 MiniMax 链不会产生该错误。 */
export const IMAGE_ALL_UNAVAILABLE = 'IMAGE_ALL_UNAVAILABLE'

/** 运行时供应商固定为 MiniMax。保留函数名兼容诊断调用方；环境变量不再改链。 */
export function imageProviderOrder(_env = process.env) { return ['minimax'] }

/** 各供应商原生位图格式(assetRelativePath 扩展名按此替换)。 */
const NATIVE_FORMAT = { kimi: 'webp', minimax: 'jpg' }

export class ImageChainError extends Error {
  constructor(code, message, extras = {}) {
    super(message)
    this.name = 'ImageChainError'
    this.code = code
    Object.assign(this, extras)
  }
}

/** 把素材相对路径扩展名换成实际格式(无扩展名时追加)。 */
export function withFormatExtension(relativePath, format) {
  const text = String(relativePath)
  const ext = path.extname(text)
  return ext ? `${text.slice(0, -ext.length)}.${format}` : `${text}.${format}`
}

/**
 * 建立运行时图片 provider。保留 minimaxProvider 注入点供离线测试；生产只读取 MiniMax 配置。
 * db / env / fetchImpl / mediaDir / minimaxModel / minimaxTimeoutMs。
 */
export function createImageProvider(options = {}) {
  const providers = {
    minimax: options.minimaxProvider ?? createMinimaxImageProvider({
      db: options.db, env: options.env, fetchImpl: options.fetchImpl,
      mediaDir: options.mediaDir, imageModel: options.minimaxModel, timeoutMs: options.minimaxTimeoutMs,
    }),
  }
  async function generate(input = {}) {
    /* AI 消费总开关:统一在链入口拦截,不消耗任何供应商(计划 §三.2.7) */
    assertAiNotPaused(options.db ?? null, options.env)

    /* SVG 只能读取历史媒体；运行时不能继续创建新的 Kimi SVG。 */
    if (input.format === 'svg') {
      throw new ImageChainError('IMAGE_FORMAT_UNSUPPORTED', '运行时图片只支持 MiniMax 位图，SVG 仅可读取历史素材')
    }

    const provider = providers.minimax
    const attemptInput = {
      ...input,
      format: NATIVE_FORMAT.minimax,
      assetRelativePath: input.assetRelativePath
        ? withFormatExtension(input.assetRelativePath, NATIVE_FORMAT.minimax)
        : undefined,
    }
    const result = await provider.generate(attemptInput)
    return { ...result, provider: 'minimax', degraded: false }
  }

  return {
    id: IMAGE_CHAIN_PROVIDER_ID,
    get modelVersion() {
      return providers.minimax.modelVersion
    },
    generate,
  }
}
