export type ScoreEventKind = 'note' | 'arpeggio' | 'chord' | 'strum'

export type ScoreEvent = {
  id: string
  measure: number
  beat: number
  kind: ScoreEventKind
  pitchesHz: number[]
  strings?: number[]
  frets?: number[]
  chordName?: string
  strumDirection?: 'down' | 'up'
  fingering?: string
  verified: boolean
}

export type PracticeMetric = {
  kind: ScoreEventKind
  hit: boolean
  timing: number
  clarity: number
  confidence: number
}

export type PracticeScore = {
  score: number | null
  accuracy: number | null
  reliable: boolean
  excludedEvents: number
}
