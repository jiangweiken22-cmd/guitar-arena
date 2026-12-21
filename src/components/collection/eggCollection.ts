/** Existing expedition treasures; ownership comes only from saved progress. */
export const EGG_COLLECTION = [
  { milestone: 7, name: '萤火音符', src: './assets/generated/egg-firefly-note-20260907.webp' },
  { milestone: 14, name: '星尘调音叉', src: './assets/generated/egg-stardust-fork-20260907.webp' },
  { milestone: 21, name: '星光节拍器', src: './assets/generated/egg-starlight-metronome-20260907.webp' },
  { milestone: 28, name: '月光拨片', src: './assets/generated/egg-moonlight-pick-20260907.webp' },
  { milestone: 35, name: '彩虹变调夹', src: './assets/generated/egg-rainbow-capo-20260907.webp' },
  { milestone: 42, name: '彩虹滑棒', src: './assets/generated/egg-rainbow-slide-20260907.webp' },
] as const

/** Known inventory eggs; a saved ID proves ownership, not acquisition source. */
export const INVENTORY_EGG_COLLECTION = [
  { id: 'egg-golden', name: '金色惊喜蛋', src: './assets/generated/egg-golden-20260907.webp' },
  { id: 'egg-qiqi-pick', name: '奇奇的拨片彩蛋', src: './assets/generated/egg-qiqi-pick-20260907.webp' },
  { id: 'egg-star-string', name: '星星琴弦彩蛋', src: './assets/generated/egg-star-string-20260907.webp' },
] as const
