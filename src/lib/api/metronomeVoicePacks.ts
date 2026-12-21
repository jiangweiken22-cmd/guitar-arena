import { apiFetch, type ApiFetchOptions } from './client'

export type MetronomeVoiceSample = { beat: 1 | 2 | 3 | 4; text: string; url: string; durationMs: number }
export type MetronomeVoicePack = {
  id: string
  name: string
  characterId: string
  voiceId?: string
  version: number
  samples: [MetronomeVoiceSample, MetronomeVoiceSample, MetronomeVoiceSample, MetronomeVoiceSample]
}

export function fetchMetronomeVoicePacks(deps: Pick<ApiFetchOptions, 'fetchImpl'> = {}): Promise<MetronomeVoicePack[]> {
  return apiFetch<{ voicePacks: MetronomeVoicePack[] }>('/metronome/voice-packs', deps).then((result) => result.voicePacks)
}
