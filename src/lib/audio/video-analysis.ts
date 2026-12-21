import { detectNoteOnset, type TargetEvent } from './audio'
import { estimatePitch } from './pitch-estimator'
import {
  alignTranscriptionEvidence,
  type PerformanceEvidence,
  type TranscriptionEvent,
} from './transcription'

export type VideoVerdict = {
  kind: 'strength' | 'improvement'
  title: string
  detail: string
  atSeconds?: number
}

export type VideoAnalysisMetrics = {
  durationSeconds: number
  voicedRatio: number
  medianCentsOff: number | null
  pitchStabilityCents: number | null
  onsetCount: number
  rhythmRegularity: number | null
  longestRunSeconds: number
  pauseCount: number
  targetMatched: number | null
  targetTotal: number | null
}

export type VideoAnalysisReport = {
  summary: string
  metrics: VideoAnalysisMetrics
  verdicts: VideoVerdict[]
}

export type AnalyzePerformancePcmInput = {
  samples: Float32Array
  sampleRate: number
  targets?: TargetEvent[]
  tuningOffsetCents?: number
}

const FRAME_SIZE = 2048
const HOP_SIZE = 512
/** Frames quieter than this are treated as silence for a line-level PCM signal. */
const VOICED_RMS_DB = -40
const PITCH_MIN_CONFIDENCE = 0.6
const MIN_ONSET_GAP_SECONDS = 0.1
const RUN_GAP_TOLERANCE_SECONDS = 0.3
const PAUSE_THRESHOLD_SECONDS = 1.2
/** Almost no audible guitar: be honest instead of inventing praise. */
const MIN_VOICED_RATIO = 0.08

const IN_TUNE_CENTS = 15
const OFF_PITCH_CENTS = 25
const STABLE_PITCH_CENTS = 20
const WOBBLY_PITCH_CENTS = 45
const STEADY_RHYTHM = 0.75
const UNEVEN_RHYTHM = 0.55

type FrameObservation = {
  timeSeconds: number
  rmsDb: number
  peak: number
  clippingRatio: number
  frequencyHz: number | null
  confidence: number
  voiced: boolean
  centsOff: number | null
}

/**
 * Analyzes decoded performance PCM entirely on-device. Every verdict is
 * derived from the measured metrics; nothing is invented when the audio
 * contains no usable guitar sound.
 */
export function analyzePerformancePcm(input: AnalyzePerformancePcmInput): VideoAnalysisReport {
  const tuningOffsetCents = input.tuningOffsetCents ?? 0
  const durationSeconds = input.samples.length / input.sampleRate
  const frames = collectFrames(input.samples, input.sampleRate, tuningOffsetCents)

  const voicedFrames = frames.filter((frame) => frame.voiced)
  const voicedRatio = frames.length ? voicedFrames.length / frames.length : 0
  const onsets = collectOnsets(frames)
  const pitched = frames.filter((frame) => frame.centsOff !== null)

  const centsValues = pitched.map((frame) => frame.centsOff as number)
  const medianCentsOff = centsValues.length >= 3 ? round1(median(centsValues)) : null
  const worstPitch = pitched.length
    ? pitched.reduce((worst, frame) =>
        Math.abs(frame.centsOff as number) > Math.abs(worst.centsOff as number) ? frame : worst)
    : null

  const pitchStabilityCents = measurePitchStability(frames, onsets)
  const { regularity: rhythmRegularity, worstIoITimeSeconds } = measureRhythm(onsets)
  const { longestRunSeconds, pauseCount, longestPauseStartSeconds } = measureRunsAndPauses(voicedFrames)

  const { targetMatched, targetTotal } = matchTargets(input, onsets, frames)

  const metrics: VideoAnalysisMetrics = {
    durationSeconds: round2(durationSeconds),
    voicedRatio: round2(voicedRatio),
    medianCentsOff,
    pitchStabilityCents,
    onsetCount: onsets.length,
    rhythmRegularity,
    longestRunSeconds: round2(longestRunSeconds),
    pauseCount,
    targetMatched,
    targetTotal,
  }

  if (voicedRatio < MIN_VOICED_RATIO || onsets.length === 0) {
    return {
      summary: `这段 ${formatSeconds(durationSeconds)} 的视频里几乎没有听到琴声，没办法给出可靠的弹奏评语。`,
      metrics,
      verdicts: [
        {
          kind: 'improvement',
          title: '没有听清琴声',
          detail:
            '整段视频里几乎没有检测到琴声，可能是音量太小、离麦克风太远，或者还没有开始弹。换个安静的地方、靠近一点弹响一些，再上传一次试试。',
        },
      ],
    }
  }

  const verdicts = buildVerdicts({
    metrics,
    medianCentsOff,
    worstPitchTimeSeconds: worstPitch?.timeSeconds,
    worstIoITimeSeconds,
    longestPauseStartSeconds,
  })

  return { summary: buildSummary(metrics), metrics, verdicts }
}

function collectFrames(samples: Float32Array, sampleRate: number, tuningOffsetCents: number): FrameObservation[] {
  const frames: FrameObservation[] = []
  const chunk = new Uint8Array(FRAME_SIZE)
  for (let start = 0; start + FRAME_SIZE <= samples.length; start += HOP_SIZE) {
    for (let index = 0; index < FRAME_SIZE; index += 1) {
      const value = samples[start + index] * 128 + 128
      chunk[index] = value < 0 ? 0 : value > 255 ? 255 : Math.round(value)
    }
    const estimate = estimatePitch(chunk, sampleRate)
    const frequencyHz = estimate.frequencyHz ?? null
    const confident = frequencyHz !== null && estimate.confidence >= PITCH_MIN_CONFIDENCE
    frames.push({
      timeSeconds: (start + FRAME_SIZE / 2) / sampleRate,
      rmsDb: estimate.rmsDb,
      peak: estimate.peak,
      clippingRatio: estimate.clippingRatio,
      frequencyHz,
      confidence: estimate.confidence,
      voiced: estimate.rmsDb >= VOICED_RMS_DB,
      centsOff: confident ? round1(centsOffNearestTwelveTet(frequencyHz) - tuningOffsetCents) : null,
    })
  }
  return frames
}

function collectOnsets(frames: FrameObservation[]): number[] {
  const onsets: number[] = []
  let previousRmsDb = -60
  let previousPeak = 0
  let previousFrequencyHz: number | null = null
  let lastOnsetSeconds = -Infinity
  for (const frame of frames) {
    if (
      frame.timeSeconds - lastOnsetSeconds >= MIN_ONSET_GAP_SECONDS &&
      detectNoteOnset({
        rmsDb: frame.rmsDb,
        peak: frame.peak,
        clippingRatio: frame.clippingRatio,
        frequencyHz: frame.frequencyHz,
        previousRmsDb,
        previousPeak,
        previousFrequencyHz,
      })
    ) {
      onsets.push(round2(frame.timeSeconds))
      lastOnsetSeconds = frame.timeSeconds
    }
    previousRmsDb = frame.rmsDb
    previousPeak = frame.peak
    previousFrequencyHz = frame.frequencyHz
  }
  return onsets
}

/** Standard deviation of each note's pitch around its own mean, pooled across notes. */
function measurePitchStability(frames: FrameObservation[], onsets: number[]): number | null {
  const pitched = frames.filter((frame) => frame.centsOff !== null)
  if (pitched.length < 3) return null
  const segments = new Map<number, number[]>()
  for (const frame of pitched) {
    let segmentIndex = -1
    for (let index = onsets.length - 1; index >= 0; index -= 1) {
      if (onsets[index] <= frame.timeSeconds + 1e-6) {
        segmentIndex = index
        break
      }
    }
    const bucket = segments.get(segmentIndex) ?? []
    bucket.push(frame.centsOff as number)
    segments.set(segmentIndex, bucket)
  }
  const residuals: number[] = []
  for (const cents of segments.values()) {
    if (cents.length < 2) continue
    const mean = cents.reduce((sum, value) => sum + value, 0) / cents.length
    for (const value of cents) residuals.push(value - mean)
  }
  if (residuals.length < 3) return null
  return round1(standardDeviation(residuals))
}

function measureRhythm(onsets: number[]): { regularity: number | null; worstIoITimeSeconds?: number } {
  if (onsets.length < 3) return { regularity: null }
  const iois: number[] = []
  for (let index = 1; index < onsets.length; index += 1) iois.push(onsets[index] - onsets[index - 1])
  const mean = iois.reduce((sum, value) => sum + value, 0) / iois.length
  if (mean <= 0) return { regularity: null }
  const cv = standardDeviation(iois) / mean
  let worstIndex = 0
  for (let index = 1; index < iois.length; index += 1) {
    if (Math.abs(iois[index] - mean) > Math.abs(iois[worstIndex] - mean)) worstIndex = index
  }
  return {
    regularity: round2(clamp01(1 - cv)),
    worstIoITimeSeconds: round2(onsets[worstIndex + 1]),
  }
}

function measureRunsAndPauses(voicedFrames: FrameObservation[]): {
  longestRunSeconds: number
  pauseCount: number
  longestPauseStartSeconds?: number
} {
  if (!voicedFrames.length) return { longestRunSeconds: 0, pauseCount: 0 }
  let longestRunSeconds = 0
  let pauseCount = 0
  let longestPauseSeconds = 0
  let longestPauseStartSeconds: number | undefined
  let runStart = voicedFrames[0].timeSeconds
  let previousTime = voicedFrames[0].timeSeconds
  for (let index = 1; index < voicedFrames.length; index += 1) {
    const gap = voicedFrames[index].timeSeconds - previousTime
    if (gap > RUN_GAP_TOLERANCE_SECONDS) {
      longestRunSeconds = Math.max(longestRunSeconds, previousTime - runStart)
      runStart = voicedFrames[index].timeSeconds
      if (gap > PAUSE_THRESHOLD_SECONDS) {
        pauseCount += 1
        if (gap > longestPauseSeconds) {
          longestPauseSeconds = gap
          longestPauseStartSeconds = previousTime
        }
      }
    }
    previousTime = voicedFrames[index].timeSeconds
  }
  longestRunSeconds = Math.max(longestRunSeconds, previousTime - runStart)
  return { longestRunSeconds, pauseCount, longestPauseStartSeconds }
}

function matchTargets(
  input: AnalyzePerformancePcmInput,
  onsets: number[],
  frames: FrameObservation[],
): { targetMatched: number | null; targetTotal: number | null } {
  const targets = input.targets
  if (!targets?.length) return { targetMatched: null, targetTotal: null }
  const events: TranscriptionEvent[] = onsets.map((onsetSeconds, index) => {
    const nearby = frames.filter(
      (frame) =>
        frame.frequencyHz !== null &&
        frame.confidence >= PITCH_MIN_CONFIDENCE &&
        frame.timeSeconds >= onsetSeconds - 0.05 &&
        frame.timeSeconds <= onsetSeconds + 0.15,
    )
    const nextOnsetSeconds = onsets[index + 1]
    return {
      id: `video-onset-${index}`,
      onsetMs: Math.round(onsetSeconds * 1000),
      durationMs: Math.max(80, Math.round(((nextOnsetSeconds ?? onsetSeconds + 0.3) - onsetSeconds) * 1000)),
      frequenciesHz: nearby.length ? [median(nearby.map((frame) => frame.frequencyHz as number))] : [],
      confidence: nearby.length
        ? nearby.reduce((sum, frame) => sum + frame.confidence, 0) / nearby.length
        : 0,
    }
  })
  const evidence: PerformanceEvidence = {
    source: 'post-practice',
    providerId: 'video-pcm-analysis',
    inputHash: `pcm:${input.sampleRate}:${input.samples.length}`,
    events,
  }
  const alignment = alignTranscriptionEvidence(targets, evidence)
  return {
    targetMatched: alignment.targetResults.filter((result) => result.classification === 'correct').length,
    targetTotal: targets.length,
  }
}

type VerdictContext = {
  metrics: VideoAnalysisMetrics
  medianCentsOff: number | null
  worstPitchTimeSeconds?: number
  worstIoITimeSeconds?: number
  longestPauseStartSeconds?: number
}

function buildVerdicts(context: VerdictContext): VideoVerdict[] {
  const { metrics, medianCentsOff } = context
  const strengths: VideoVerdict[] = []
  const improvements: VideoVerdict[] = []

  if (medianCentsOff !== null) {
    const absolute = Math.abs(medianCentsOff)
    if (absolute <= IN_TUNE_CENTS) {
      strengths.push({
        kind: 'strength',
        title: '音准很不错',
        detail: `整体音高偏差的中位数只有 ${absolute} 音分（人耳一般要到 15 音分以上才容易听出来），音都落在了该在的位置。`,
      })
    } else if (absolute > OFF_PITCH_CENTS) {
      improvements.push({
        kind: 'improvement',
        title: '音准有点跑偏',
        detail: `整体音高${medianCentsOff > 0 ? '偏高' : '偏低'}约 ${absolute} 音分。可以先用调音器校准琴弦，再放慢速度练一遍，注意听每个音落稳了没有。`,
        atSeconds: context.worstPitchTimeSeconds,
      })
    }
  }

  if (metrics.pitchStabilityCents !== null) {
    if (metrics.pitchStabilityCents <= STABLE_PITCH_CENTS) {
      strengths.push({
        kind: 'strength',
        title: '每个音都站得很稳',
        detail: `连续音符内部的音高波动只有约 ${metrics.pitchStabilityCents} 音分，按弦的手指保持得很好。`,
      })
    } else if (metrics.pitchStabilityCents > WOBBLY_PITCH_CENTS) {
      improvements.push({
        kind: 'improvement',
        title: '音高有点晃',
        detail: `一个音还没结束时音高会晃动约 ${metrics.pitchStabilityCents} 音分，常见于按弦力气松掉。试着把一个长音弹稳、听它直直地延续，再换下一句。`,
      })
    }
  }

  if (metrics.rhythmRegularity !== null) {
    if (metrics.rhythmRegularity >= STEADY_RHYTHM) {
      strengths.push({
        kind: 'strength',
        title: '节奏很均匀',
        detail: `相邻音之间的间隔很一致（稳定度 ${Math.round(metrics.rhythmRegularity * 100)} 分），跟着这个感觉继续保持。`,
        atSeconds: context.worstIoITimeSeconds,
      })
    } else if (metrics.rhythmRegularity < UNEVEN_RHYTHM) {
      improvements.push({
        kind: 'improvement',
        title: '节奏忽快忽慢',
        detail: `相邻音之间的间隔差异比较大（稳定度只有 ${Math.round(metrics.rhythmRegularity * 100)} 分）。可以开着节拍器，用一半的速度把这段再练几遍。`,
        atSeconds: context.worstIoITimeSeconds,
      })
    }
  }

  if (metrics.voicedRatio >= 0.5) {
    strengths.push({
      kind: 'strength',
      title: '琴声听得很清楚',
      detail: `整段视频里约 ${Math.round(metrics.voicedRatio * 100)}% 的时间都听到了稳定的琴声，收音状态很好。`,
    })
  }

  if (metrics.pauseCount >= 2) {
    improvements.push({
      kind: 'improvement',
      title: '中间停顿有点多',
      detail: `检测到 ${metrics.pauseCount} 次超过 1.2 秒的停顿。建议把曲子分成几个小段，每段单独慢练到不卡壳，再连起来弹。`,
      atSeconds: context.longestPauseStartSeconds,
    })
  } else if (
    metrics.pauseCount >= 1 &&
    metrics.durationSeconds >= 8 &&
    metrics.longestRunSeconds < metrics.durationSeconds * 0.25
  ) {
    improvements.push({
      kind: 'improvement',
      title: '连续弹奏还有点短',
      detail: `最长一段连续弹奏只有 ${formatSeconds(metrics.longestRunSeconds)}。先挑最容易卡的那一句反复慢练，连贯度会越来越好。`,
      atSeconds: context.longestPauseStartSeconds,
    })
  }

  if (metrics.targetTotal !== null && metrics.targetMatched !== null && metrics.targetTotal > 0) {
    const ratio = metrics.targetMatched / metrics.targetTotal
    if (ratio >= 0.8) {
      strengths.push({
        kind: 'strength',
        title: '谱面完成度很高',
        detail: `谱面上的 ${metrics.targetTotal} 个目标音弹对了 ${metrics.targetMatched} 个，已经很接近完整通关了。`,
      })
    } else if (ratio <= 0.5) {
      improvements.push({
        kind: 'improvement',
        title: '对照谱面再核对一下',
        detail: `谱面上的 ${metrics.targetTotal} 个目标音只对上了 ${metrics.targetMatched} 个。把没对上的小节单独拎出来慢练，会更有效。`,
      })
    }
  }

  if (!strengths.length && !improvements.length) {
    strengths.push({
      kind: 'strength',
      title: '听到了你的弹奏',
      detail: `这段视频里检测到 ${metrics.onsetCount} 个起音，整体在可继续打磨的范围内。保持练习，下次争取更多「弹得好」的标签。`,
    })
  }

  return [...strengths, ...improvements]
}

function buildSummary(metrics: VideoAnalysisMetrics): string {
  const parts = [`这段 ${formatSeconds(metrics.durationSeconds)} 的弹奏共听到 ${metrics.onsetCount} 个起音`]
  if (metrics.medianCentsOff !== null) {
    parts.push(Math.abs(metrics.medianCentsOff) <= IN_TUNE_CENTS ? '音准整体不错' : '音准还有提升空间')
  }
  if (metrics.rhythmRegularity !== null) {
    parts.push(metrics.rhythmRegularity >= STEADY_RHYTHM ? '节奏平稳' : metrics.rhythmRegularity < UNEVEN_RHYTHM ? '节奏还不够匀' : '节奏基本稳定')
  }
  return `${parts.join('，')}。`
}

function centsOffNearestTwelveTet(frequencyHz: number): number {
  const nearestSemitone = Math.round(12 * Math.log2(frequencyHz / 440))
  const nearestFrequency = 440 * 2 ** (nearestSemitone / 12)
  return 1200 * Math.log2(frequencyHz / nearestFrequency)
}

function median(values: number[]): number {
  const ordered = [...values].sort((left, right) => left - right)
  const middle = Math.floor(ordered.length / 2)
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2
}

function standardDeviation(values: number[]): number {
  if (values.length < 2) return 0
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length
  return Math.sqrt(variance)
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function formatSeconds(seconds: number): string {
  return `${Math.max(1, Math.round(seconds))} 秒`
}
