export type PitchEstimate = {
  frequencyHz?: number
  confidence: number
  rmsDb: number
  peak: number
  clippingRatio: number
}

/**
 * Estimates one guitar-range fundamental from decoded PCM frames.
 * Chords may resolve to one dominant partial, so callers must use this only
 * as narrow pitch evidence and never as proof of fingering or strum direction.
 */
export function estimatePitch(buffer: Uint8Array, sampleRate = 48_000): PitchEstimate {
  if (buffer.length < 32 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { confidence: 0, rmsDb: -60, peak: 0, clippingRatio: 0 }
  }

  const samples = new Float64Array(buffer.length)
  let sum = 0
  let peak = 0
  let clipped = 0
  for (let index = 0; index < buffer.length; index += 1) {
    const value = (buffer[index] - 128) / 128
    samples[index] = value
    sum += value
    peak = Math.max(peak, Math.abs(value))
    if (Math.abs(value) >= 0.98) clipped += 1
  }

  const mean = sum / samples.length
  let energy = 0
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] -= mean
    energy += samples[index] * samples[index]
  }
  const rms = Math.sqrt(energy / samples.length)
  const rmsDb = roundDb(20 * Math.log10(Math.max(rms, 1e-6)) + 0.5)
  const clippingRatio = clipped / samples.length
  const base = { confidence: 0, rmsDb, peak, clippingRatio }
  if (rms < 0.008 || clippingRatio >= 0.05) return base

  const minLag = Math.max(2, Math.floor(sampleRate / 1_200))
  const maxLag = Math.min(samples.length - 2, Math.ceil(sampleRate / 70))
  let bestLag = -1
  let bestCorrelation = -1
  const correlations: number[] = []
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let numerator = 0
    let leftEnergy = 0
    let rightEnergy = 0
    for (let index = 0; index + lag < samples.length; index += 1) {
      const left = samples[index]
      const right = samples[index + lag]
      numerator += left * right
      leftEnergy += left * left
      rightEnergy += right * right
    }
    const correlation = numerator / Math.sqrt(Math.max(leftEnergy * rightEnergy, 1e-12))
    correlations[lag] = correlation
    if (correlation > bestCorrelation) {
      bestCorrelation = correlation
      bestLag = lag
    }
  }

  if (bestLag < 0 || bestCorrelation < 0.55) return base
  const threshold = bestCorrelation * 0.98
  for (let lag = minLag + 1; lag < maxLag; lag += 1) {
    const current = correlations[lag] ?? -1
    if (current >= threshold && current >= (correlations[lag - 1] ?? -1) && current >= (correlations[lag + 1] ?? -1)) {
      bestLag = lag
      bestCorrelation = current
      break
    }
  }
  const left = correlations[bestLag - 1] ?? bestCorrelation
  const right = correlations[bestLag + 1] ?? bestCorrelation
  const denominator = left - 2 * bestCorrelation + right
  const correction = Math.abs(denominator) > 1e-9 ? 0.5 * (left - right) / denominator : 0
  const lag = bestLag + Math.max(-0.5, Math.min(0.5, correction))
  const frequencyHz = sampleRate / lag
  if (frequencyHz < 70 || frequencyHz > 1_200) return base
  return { ...base, frequencyHz, confidence: Math.max(0, Math.min(1, bestCorrelation)) }
}

/**
 * Estimates fundamental frequency in [70 Hz, 1200 Hz] from normalized Float32 PCM frames.
 * Uses RMS silence gating, normalized cross-correlation (zero window-edge bias),
 * MPM first-major-peak octave disambiguation, and 3-point parabolic interpolation
 * to achieve sub-cent accuracy down to 6th string E2 (82.41 Hz) at fftSize = 4096.
 */
export function estimatePitchFloat32(buffer: Float32Array, sampleRate = 48_000): number | null {
  const length = buffer.length
  if (length < 64 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return null
  }

  let sum = 0
  for (let index = 0; index < length; index += 1) {
    const sample = buffer[index] ?? 0
    if (!Number.isFinite(sample)) return null
    sum += sample
  }

  const mean = sum / length
  const samples = new Float64Array(length)
  const prefixSq = new Float64Array(length + 1)
  let energy = 0
  for (let index = 0; index < length; index += 1) {
    const centered = buffer[index] - mean
    samples[index] = centered
    energy += centered * centered
    prefixSq[index + 1] = energy
  }

  const rms = Math.sqrt(energy / length)
  if (rms < 0.008) {
    return null
  }

  // Start correlation from lag = 2 so ultra-high frequencies (> 1200 Hz) hit their true fundamental peak first
  // instead of aliasing into a 2T / 3T sub-harmonic inside [70, 1200] Hz.
  const minLag = 2
  const maxLag = Math.min(length - 2, Math.ceil(sampleRate / 66))
  if (minLag >= maxLag) {
    return null
  }

  const correlations = new Float64Array(maxLag + 2)
  correlations.fill(-1)

  for (let lag = minLag - 1; lag <= maxLag + 1; lag += 1) {
    if (lag < 1 || lag >= length) continue
    const span = length - lag
    let numerator = 0
    for (let index = 0; index < span; index += 1) {
      numerator += samples[index] * samples[index + lag]
    }
    const leftEnergy = prefixSq[span]
    const rightEnergy = prefixSq[length] - prefixSq[lag]
    const denom = Math.sqrt(Math.max(leftEnergy * rightEnergy, 1e-18))
    correlations[lag] = numerator / denom
  }

  type CandidatePeak = {
    lag: number
    refinedLag: number
    peakHeight: number
  }

  const peaks: CandidatePeak[] = []
  let maxPeakHeight = -1

  // Skip initial descending slope near minLag until correlation begins rising or crosses below zero.
  let searchStart = minLag
  while (searchStart < maxLag && correlations[searchStart] > correlations[searchStart + 1] && correlations[searchStart] > 0) {
    searchStart += 1
  }

  for (let lag = searchStart; lag <= maxLag; lag += 1) {
    const current = correlations[lag]
    const prev = correlations[lag - 1]
    const next = correlations[lag + 1]
    if (current < 0.55) continue
    if (current >= prev && current > next) {
      const denominator = prev - 2 * current + next
      const rawDelta = Math.abs(denominator) > 1e-12 ? (0.5 * (prev - next)) / denominator : 0
      const delta = Math.max(-0.5, Math.min(0.5, rawDelta))
      const peakHeight = current - 0.25 * (prev - next) * delta
      const refinedLag = lag + delta
      peaks.push({ lag, refinedLag, peakHeight })
      if (peakHeight > maxPeakHeight) {
        maxPeakHeight = peakHeight
      }
    }
  }

  if (peaks.length === 0 || maxPeakHeight < 0.6) {
    return null
  }

  const relativeThreshold = maxPeakHeight * 0.92
  const chosen = peaks.find((peak) => peak.peakHeight >= relativeThreshold) ?? peaks[0]
  const frequencyHz = sampleRate / chosen.refinedLag
  if (!Number.isFinite(frequencyHz) || frequencyHz < 70 || frequencyHz > 1_200) {
    return null
  }

  return frequencyHz
}

function roundDb(value: number): number {
  return Math.round(value * 10) / 10
}
