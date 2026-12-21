/**
 * 完整吉他技能树(教学路线图),节点结构取自复旦大学吉他协会教材三页:
 *  - 第2页(左手线):单/指/和/体 分支 + 左手技巧列
 *  - 第3页(右手线):拨/拍/扫 分支
 *  - 第4页:职业选择(古典/指弹/民谣,见 skills.ts GUITAR_CLASSES)
 * ours 字段把教材节点与我们可追踪的技巧(domain/skills.ts)对应起来:
 * 只有带 ours 的节点会显示真实点亮 LV 与老师评级;其余节点是教学路线预告(未开放),
 * 不虚构解锁进度。
 */

/** LV 等级说明(教材原文):展示在完整技能树页。 */
export const LEVEL_LEGEND = [
  { lv: 1, name: '初解级', note: '对技巧有初步认识,尚不能熟练使用' },
  { lv: 2, name: '惯用级', note: '能在慢速与简单片段中稳定使用' },
  { lv: 3, name: '应用级', note: '能在完整曲目中自如使用' },
]

/** 节点徽章(20261001 原型批次):圆形满版 3D 黏土 + 按节点色彩编码 + 同色细环,透明底;
   分支根/三感用 prototype-skill-branch 系列;ours 节点在视图层优先用在练卡(skill-card)图标。 */
const skillNodeBadge = (slug: string) => `./assets/generated/prototype-skill-node-${slug}-20261001-transparent.png`
const skillBranchBadge = (slug: string) => `./assets/generated/prototype-skill-branch-${slug}-20261001-transparent.png`
/** 旧版水彩图标(20260907/20260910):新徽章缺失时的中段回退,过渡期结束后随旧素材退役。 */
const legacyNodeBadge = (slug: string) => `./assets/generated/sk-${slug}-20260907.webp`
const legacyBranchBadge = (slug: string) => `./assets/generated/sk-${slug}-20260910.webp`

/* 节点名 → 素材 slug 与系列(branch=分支根/三感,node=技巧节点);新旧两套图都从这张表生成。 */
const SKILL_ICON_SOURCES: Record<string, { slug: string; family: 'node' | 'branch' }> = {
  /* 技能系根节点与三感(branch 系列) */
  '基本天赋': { slug: 'talent-body', family: 'branch' },
  '基础单音': { slug: 'basic-single', family: 'branch' },
  '基础指力': { slug: 'basic-finger', family: 'branch' },
  '基础和弦': { slug: 'basic-chord', family: 'branch' },
  '手臂弹性': { slug: 'arm-elastic', family: 'branch' },
  '手腕弹性': { slug: 'wrist-elastic', family: 'branch' },
  '节奏感': { slug: 'rhythm-sense', family: 'branch' },
  '音感': { slug: 'pitch-sense', family: 'branch' },
  '律动感': { slug: 'groove-sense', family: 'branch' },
  '泛音': { slug: 'harmonic', family: 'node' },
  '单音消音': { slug: 'mute-note', family: 'node' },
  '指力': { slug: 'finger-strength', family: 'node' },
  '跨度': { slug: 'finger-span', family: 'node' },
  '运指速度': { slug: 'finger-speed', family: 'node' },
  '横按和弦': { slug: 'barre-chord', family: 'node' },
  '横按转换': { slug: 'barre-change', family: 'node' },
  '左手护弦': { slug: 'mute-guard', family: 'node' },
  '指型天赋': { slug: 'hand-talent', family: 'node' },
  '锤音': { slug: 'hammer-on', family: 'node' },
  '勾音': { slug: 'pull-off', family: 'node' },
  '滑音': { slug: 'slide-note', family: 'node' },
  '推弦': { slug: 'bend-note', family: 'node' },
  '颤音': { slug: 'vibrato', family: 'node' },
  '揉弦': { slug: 'rub-string', family: 'node' },
  '开-横转换': { slug: 'open-barre-change', family: 'node' },
  '左手切音': { slug: 'left-mute', family: 'node' },
  '下拨': { slug: 'down-pluck', family: 'node' },
  '靠拨': { slug: 'rest-stroke', family: 'node' },
  '上拨': { slug: 'up-pluck', family: 'node' },
  '二指交替': { slug: 'two-finger-alt', family: 'node' },
  '交替根音': { slug: 'alt-bass', family: 'node' },
  '闷音': { slug: 'palm-mute', family: 'node' },
  '琶音': { slug: 'arpeggio', family: 'node' },
  '点靠交替': { slug: 'rest-alt', family: 'node' },
  '三指法': { slug: 'three-finger', family: 'node' },
  '反琶音': { slug: 'reverse-arpeggio', family: 'node' },
  '轮指': { slug: 'tremolo', family: 'node' },
  '人工泛音': { slug: 'art-harmonic', family: 'node' },
  'SLAP': { slug: 'slap', family: 'node' },
  '拍弦技': { slug: 'tap-string', family: 'node' },
  '打板技': { slug: 'drum-board', family: 'node' },
  'AM': { slug: 'am-tech', family: 'node' },
  'PM': { slug: 'pm-tech', family: 'node' },
  '拍泛音': { slug: 'slap-harmonic', family: 'node' },
  '点泛音': { slug: 'tap-harmonic', family: 'node' },
  '大鱼切': { slug: 'big-fish-cut', family: 'node' },
  '小鱼切': { slug: 'small-fish-cut', family: 'node' },
  '重五和弦': { slug: 'power-chord', family: 'node' },
  '复合切扫': { slug: 'combo-cut-strum', family: 'node' },
  '分区扫弦': { slug: 'zone-strum', family: 'node' },
  '速扫': { slug: 'fast-strum', family: 'node' },
  '三连扫': { slug: 'triplet-strum', family: 'node' },
  '轮扫': { slug: 'tremolo-strum', family: 'node' },
}

export const SKILL_ICONS: Record<string, string> = Object.fromEntries(
  Object.entries(SKILL_ICON_SOURCES).map(([name, { slug, family }]) => [name, family === 'branch' ? skillBranchBadge(slug) : skillNodeBadge(slug)]),
)
/** SKILL_ICONS 的同键旧版回退(2026-09 水彩批次),BitmapImage 回退链中段用。 */
export const SKILL_ICONS_LEGACY: Record<string, string> = Object.fromEntries(
  Object.entries(SKILL_ICON_SOURCES).map(([name, { slug, family }]) => [name, family === 'branch' ? legacyBranchBadge(slug) : legacyNodeBadge(slug)]),
)

/** 每个技能的一句教学说明(诚实撰写,不虚构功能)。 */
export const SKILL_INFO: Record<string, string> = {
  '空弦控制': '不用按弦的空弦也要弹得干净:右手落点稳、音量匀,是全部单音的底子。',
  '泛音': '轻触琴弦特定位置再离手,弹出铃铛一样的空灵泛音。',
  '音阶旋律': '照着音阶把旋律一个个音弹准、连贯,先慢后快。',
  '单音消音': '弹完一个单音要会"收住"它,不让余音糊到下一个音。',
  '独立性': '左手四根手指各自独立起落,互不牵扯。',
  '指力': '按弦要有劲儿又不用蛮力,指尖立住,声音才实。',
  '跨度': '手指能伸多远,决定你能按到多大的把位。',
  '运指速度': '手指跑得快还要跑得准,靠慢练一点点提上来。',
  '开放和弦': '最基础的开放把位和弦,按稳每根弦、弹响每根弦。',
  '横按和弦': '食指横按一品当"变调夹",是和弦上把位的第一步。',
  '横按转换': '横按和弦之间快速换把,保持节拍不断。',
  '左手护弦': '不发声的弦用左手轻轻盖住,和弦才干净。',
  '指型天赋': '把各种指型练成肌肉记忆,看到和弦手就自己会动。',
  '节奏感': '心里一直有拍子,弹出来的音才稳。',
  '音感': '能听出音高对不对、好不好听,是自己最好的老师。',
  '律动感': '让音乐有"摇摆"的感觉,不只是对,还要有味道。',
  '锤音': '手指像小锤子一样敲下去,不用右手也能出音。',
  '勾音': '按着的指头像小钩子一样勾开琴弦,带出下一个音。',
  '滑音': '手指按住弦滑到目标品,两个音之间连成一条线。',
  '推弦': '把弦往上推一点点,音高变高,很有味道的技巧。',
  '颤音': '按住的手指轻轻快速颤动,让长音会"唱歌"。',
  '揉弦': '手腕带动手指小幅度揉动,长音立刻温柔起来。',
  '开放转换': '开放和弦之间快速换手,弹唱不走样。',
  '开-横转换': '开放把位与横按把位之间自由切换。',
  '左手切音': '左手瞬间放松"切"掉声音,做干脆的停顿。',
  '下拨': '拨片向下拨弦,最基础也最常用的拨法。',
  '靠拨': '拨完一根弦顺势停靠在下一根弦上,声音更稳。',
  '上拨': '拨片向上回拨,和下拨轮流配合。',
  '二指交替': '食指中指轮流拨同一根弦,速度立刻翻倍。',
  '交替根音': '低音弦轮流落点,伴奏立刻有了走路的感觉。',
  '闷音': '手掌轻压琴桥附近的弦,弹出短促有力的闷声。',
  '分解': '把和弦拆成一个一个音依次弹,像小溪流一样。',
  '琶音': '分解再升级,音符像珍珠一样一颗颗滚出来。',
  '点靠交替': '点弦与靠弦交替,右手的小舞步。',
  '三指法': '三根手指分工合作,指弹的核心功夫。',
  '反琶音': '反着来的琶音,音响效果焕然一新。',
  '轮指': '手指像小轮子一样连续快速滚过琴弦。',
  '人工泛音': '右手一边按品一边制造泛音,高级的空灵音。',
  'SLAP': '拇指敲击低音弦,吉他也能当打击乐。',
  '拍弦技': '拍打琴弦出声,节奏立刻有鼓点。',
  '打板技': '敲击吉他面板打节奏,一个人就是小乐队。',
  'AM': '终极技巧:击弦与泛音一体的 AM 技法。',
  'PM': '终极技巧:掌根敲击加闷音的 PM 技法。',
  '拍泛音': '拍着弹出泛音,又酷又好听。',
  '点泛音': '轻点指板弹出泛音,指尖的小魔法。',
  '大鱼切': '大鱼际切音,扫弦中的干净停顿。',
  '下扫': '从上往下扫过琴弦,最常用的扫法。',
  '上扫': '从下往上回扫,和下扫是一对好兄弟。',
  '小鱼切': '小鱼际切音,更轻更快的停顿。',
  '重五和弦': '强力和弦,摇滚的声音来自它。',
  '复合扫弦': '扫弦与切音组合,节奏立刻有了花样。',
  '复合切扫': '复合扫弦加切音,进阶节奏武器。',
  '分区扫弦': '高音区低音区分开扫,层次立刻分明。',
  '速扫': '快速连续扫弦,场面瞬间热烈。',
  '三连扫': '三连音扫法,摇摆感的来源。',
  '轮扫': '扫弦像轮子一样转个不停,舞台效果拉满。',
}
