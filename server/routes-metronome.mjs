/** Optional published MiniMax/TTS voice packs for the local metronome. */
import { contentView } from './content.mjs'
import { requireUser, sendJson } from './http.mjs'

const SAMPLE_KEYS = ['one', 'two', 'three', 'four']
const SAMPLE_TEXT = { one: '一', two: '二', three: '三', four: '四' }

function voicePackView(row) {
  const item = contentView(row)
  const samples = SAMPLE_KEYS.map((key, index) => ({
    beat: index + 1,
    text: SAMPLE_TEXT[key],
    url: item.payload.samples[key].url,
    durationMs: Number(item.payload.samples[key].durationMs),
  }))
  return {
    id: item.key,
    name: item.title,
    characterId: item.payload.characterId,
    ...(item.payload.voiceId ? { voiceId: item.payload.voiceId } : {}),
    version: item.version,
    samples,
  }
}

function handleListVoicePacks(db, req, res) {
  requireUser(db, req)
  const rows = db.prepare("SELECT * FROM content_items WHERE type = 'metronome-voice-pack' AND status = 'published' ORDER BY rowid").all()
  sendJson(res, 200, { voicePacks: rows.map(voicePackView) })
}

export const metronomeRoutes = [
  { method: 'GET', path: '/api/v1/metronome/voice-packs', handler: handleListVoicePacks },
]
