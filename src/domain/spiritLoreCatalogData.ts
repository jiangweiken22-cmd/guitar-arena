/**
 * Canonical 200-Card Spirit Worldbuilding Catalog Metadata (spirit-001 .. spirit-200).
 * Generated deterministically from server/spirit-cards.json to power:
 *  - 8 Canonical Spirit Lineages (琴灵 / 独角兽飞马 / 魔灵 / 仙灵 / 精灵 / 树灵 / 夜灵 / 幽灵)
 *  - Per-card Character Story (人物故事), Spirit Practice Quest (精灵任务介绍),
 *    and Tactical Skill Usage & Musical Origin (技能如何使用及由来).
 */

export type SpiritLineageId =
  | 'instrument_spirit'
  | 'unicorn_pegasus'
  | 'arcane_demon_spirit'
  | 'celestial_fairy'
  | 'elemental_elf'
  | 'tree_spirit'
  | 'night_spirit'
  | 'phantom_spirit'

export type SpiritSubKind =
  | 'pegasus'
  | 'unicorn'
  | 'jelly'
  | 'fox'
  | 'whale'
  | 'drum'
  | 'bell'
  | 'strings'
  | 'scroll'
  | 'default'

export type SpiritCatalogLoreSeed = {
  title: string
  lineage: SpiritLineageId
  motif: string
  flavor: string
  abilityName: string
  abilityText: string
  subKind: SpiritSubKind
}

export const SPIRIT_LORE_SEED_BY_ID: Readonly<Record<string, SpiritCatalogLoreSeed>> = {
  "spirit-001": {
    "title": "芽弦丁",
    "lineage": "tree_spirit",
    "motif": "顶着嫩芽的圆滚小木灵怀抱单弦木琴，坐在苔藓上，脚边冒出两片新叶，神情怯生生",
    "flavor": "它只会弹一个音，却总是准时落在拍子上。",
    "abilityName": "初芽和音",
    "abilityText": "登场：治疗己方一只精灵1点生命。",
    "subKind": "strings"
  },
  "spirit-002": {
    "title": "苔须拨片",
    "lineage": "elemental_elf",
    "motif": "浑身苔须的小精灵举着一片叶形拨片，踮脚向前，指尖弹出浅绿音波，眉眼带笑",
    "flavor": "苔须扫过琴弦，连风都放轻了脚步。",
    "abilityName": "苔绒低语",
    "abilityText": "登场：使一只敌方精灵本回合攻击-1。",
    "subKind": "default"
  },
  "spirit-003": {
    "title": "蕨芽琴童",
    "lineage": "elemental_elf",
    "motif": "卷曲蕨芽做成发冠的小琴童，抱着半圆木琴侧身拨弦，裙摆由蕨叶层层叠成",
    "flavor": "它说琴声要轻，嫩芽才肯从土里探头。",
    "abilityName": "卷叶安眠曲",
    "abilityText": "合奏：治疗己方一只精灵2点生命。",
    "subKind": "strings"
  },
  "spirit-004": {
    "title": "藤须叩木者",
    "lineage": "tree_spirit",
    "motif": "长臂藤须木灵用指节敲击空心树桩，木纹荡出圆环音浪，藤蔓缠在手臂上",
    "flavor": "敲三下树桩，森林就回它一段旋律。",
    "abilityName": "叩木回礼",
    "abilityText": "攻击后：若此精灵本回合被治疗过，抽1张牌。",
    "subKind": "default"
  },
  "spirit-005": {
    "title": "松脂守弦",
    "lineage": "tree_spirit",
    "motif": "透明松脂凝成的小卫士，双手举着弓形松枝作盾，脚边滴落的琥珀色松脂发亮",
    "flavor": "它凝固成盾，把最后一滴树脂留给同伴。",
    "abilityName": "琥珀舍身",
    "abilityText": "守护。离场：使己方另一只精灵永久+1生命上限，并治疗它1点。",
    "subKind": "strings"
  },
  "spirit-006": {
    "title": "蘑菇节拍手",
    "lineage": "elemental_elf",
    "motif": "菌伞做帽的小精灵双手拍打圆鼓，鼓面绘着年轮，脚边蘑菇随节奏摇摆",
    "flavor": "它的节拍很慢，慢到伤口都跟上了。",
    "abilityName": "菌伞慢拍",
    "abilityText": "回合开始：治疗己方一只精灵1点生命。",
    "subKind": "default"
  },
  "spirit-007": {
    "title": "溪苔水弦",
    "lineage": "elemental_elf",
    "motif": "披着水苔的小精灵立在浅溪中，指尖拉出一根水做的弦，水滴悬在半空发亮",
    "flavor": "水弦一响，对岸的脚步便停在半空。",
    "abilityName": "流水止拍",
    "abilityText": "登场：使一只敌方精灵休止。",
    "subKind": "strings"
  },
  "spirit-008": {
    "title": "桦皮小鼓手",
    "lineage": "tree_spirit",
    "motif": "白桦树皮卷成的小鼓手，胸前挂着树皮小鼓，双臂扬起，身后飘着细碎树皮屑",
    "flavor": "第二声鼓落下时，整片白桦林都站直了。",
    "abilityName": "树皮强拍",
    "abilityText": "合奏：本回合此精灵攻击+2。",
    "subKind": "drum"
  },
  "spirit-009": {
    "title": "荨麻弦刺",
    "lineage": "elemental_elf",
    "motif": "周身长满细刺的荨麻精灵，把锯齿叶片当琴拨，侧身弓步，刺尖泛着浅绿微光",
    "flavor": "别碰它的刺，那是它最锋利的一根弦。",
    "abilityName": "刺叶刮弦",
    "abilityText": "攻击后：被攻击的敌方精灵本回合攻击-1。",
    "subKind": "strings"
  },
  "spirit-010": {
    "title": "汁液疗者",
    "lineage": "celestial_fairy",
    "motif": "半透明树汁凝成的水滴形精灵，双手捧着一颗露珠，露珠里浮着小树苗，缓缓弯腰",
    "flavor": "它把树汁熬成露珠，一颗能暖一整夜。",
    "abilityName": "露珠包裹",
    "abilityText": "登场：治疗己方一只精灵3点生命，并使其获得1层护盾。",
    "subKind": "default"
  },
  "spirit-011": {
    "title": "老橡节拍师",
    "lineage": "tree_spirit",
    "motif": "胡须如树根的老橡木灵，拄着节拍杖闭眼点头，肩头停着一只苔绿色小鸟",
    "flavor": "年轮是它写下的谱，一圈一拍，从不漏拍子。",
    "abilityName": "年轮加拍",
    "abilityText": "回合结束：若本回合打出至少2张精灵牌，使己方一只精灵永久攻击+1。",
    "subKind": "default"
  },
  "spirit-012": {
    "title": "腐木回声匠",
    "lineage": "tree_spirit",
    "motif": "空心腐木雕成的小工匠，抱着一截会共鸣的圆木筒，侧耳倾听，身周浮着涟漪状纹",
    "flavor": "它倒下的地方，还留着半句未散的共鸣。",
    "abilityName": "空心余响",
    "abilityText": "离场：使一只敌方精灵休止。",
    "subKind": "default"
  },
  "spirit-013": {
    "title": "藤蔓合奏团",
    "lineage": "tree_spirit",
    "motif": "三根藤蔓拧成的小乐团，各自抱着叶笛与木拨，藤须互相牵着，围成半圆齐奏",
    "flavor": "三根藤知道自己弹不准，于是决定一起弹。",
    "abilityName": "藤臂齐奏",
    "abilityText": "合奏：选择己方另一只攻击至少为1的精灵；它永久攻击-1并获得1层护盾，此精灵永久攻击+1。",
    "subKind": "default"
  },
  "spirit-014": {
    "title": "露珠琴匣",
    "lineage": "instrument_spirit",
    "motif": "露珠形的透明琴匣精灵，半开的匣中伸出细弦，四周洒下细小水珠与柔光",
    "flavor": "匣子一开，整片林子的叶子都湿了眼眶。",
    "abilityName": "晨露同沐",
    "abilityText": "登场：治疗己方所有精灵2点生命。",
    "subKind": "strings"
  },
  "spirit-015": {
    "title": "白桦共鸣柱",
    "lineage": "tree_spirit",
    "motif": "白桦树皮包身的柱形精灵，身上横向裂开数道发声缝，双臂张开，背后飘落树皮卷",
    "flavor": "它把远方的声音搬过来，一句也不肯弄丢。",
    "abilityName": "林间传声",
    "abilityText": "回合开始：若己方场上有3只或以上精灵，抽1张牌。",
    "subKind": "default"
  },
  "spirit-016": {
    "title": "苔石低音兽",
    "lineage": "arcane_demon_spirit",
    "motif": "圆钝苔石成身的低音兽，背上嵌着一根粗木弦，四足踏地，石缝间冒出柔软青苔",
    "flavor": "它一开口，连溪水都忘了往哪流。",
    "abilityName": "沉石低鸣",
    "abilityText": "守护。攻击后：使被攻击的敌方精灵休止。",
    "subKind": "default"
  },
  "spirit-017": {
    "title": "森弦古木王",
    "lineage": "tree_spirit",
    "motif": "枝干虬结的古木王，胸前横着七根藤弦，头顶生着一圈年轮冠，垂手而立",
    "flavor": "它不必出声，风自会替它翻到下一页谱。",
    "abilityName": "万叶齐声",
    "abilityText": "合奏：治疗己方所有精灵2点生命，然后使一只敌方精灵休止。",
    "subKind": "strings"
  },
  "spirit-018": {
    "title": "菌伞回响使",
    "lineage": "phantom_spirit",
    "motif": "菌伞层层叠成喇叭状的精灵，捧着一朵会回音的蘑菇，侧头倾听自己弹出的音波",
    "flavor": "它对山谷喊了一声，山谷还它一整个菌林。",
    "abilityName": "伞下回音",
    "abilityText": "回声。登场：治疗己方一只精灵2点，并给予它1层护盾。",
    "subKind": "default"
  },
  "spirit-019": {
    "title": "枯枝静默者",
    "lineage": "phantom_spirit",
    "motif": "干枯枝条编成的瘦长精灵，面容平静，双手合拢一根断弦，周身飘着细碎的灰绿光点",
    "flavor": "它不弹琴，只负责让别人的琴暂时闭嘴。",
    "abilityName": "断弦止语",
    "abilityText": "登场：沉默一只敌方精灵。",
    "subKind": "default"
  },
  "spirit-020": {
    "title": "万木合鸣",
    "lineage": "tree_spirit",
    "motif": "巨大树形精灵张开双臂，枝干间绷起无数藤弦，年轮在胸口亮起，根系如裙摆铺开",
    "flavor": "当第一根弦被拨动，整座森林都成了乐器。",
    "abilityName": "森之总谱",
    "abilityText": "登场：己方全体精灵永久攻击+1，并治疗2点。合奏：再触发一次此登场效果。",
    "subKind": "default"
  },
  "spirit-021": {
    "title": "滴答水精",
    "lineage": "elemental_elf",
    "motif": "水滴形小精灵踮脚拨动水纹琴弦，脚下涟漪圈圈扩散",
    "flavor": "它总在第二滴水里才开口唱歌。",
    "abilityName": "初涟漪",
    "abilityText": "登场：若本回合你已打出过其他精灵，抽1张牌。",
    "subKind": "default"
  },
  "spirit-022": {
    "title": "海螺哨兵",
    "lineage": "elemental_elf",
    "motif": "螺壳小哨兵举着海螺站岗，身后卷起半圆浪墙",
    "flavor": "壳口一转，浪就打不进来。",
    "abilityName": "螺壳护壁",
    "abilityText": "登场：获得1层护盾。",
    "subKind": "default"
  },
  "spirit-023": {
    "title": "浪花小鼓手",
    "lineage": "instrument_spirit",
    "motif": "浪花小鼓手挥动贝壳鼓槌，水珠随节拍高高跳起",
    "flavor": "它敲两下，海就应一声。",
    "abilityName": "碎浪节拍",
    "abilityText": "攻击后：使一只友方精灵本回合攻击+1。",
    "subKind": "drum"
  },
  "spirit-024": {
    "title": "鲸歌学徒",
    "lineage": "elemental_elf",
    "motif": "幼鲸学徒抱着小竖琴，尾鳍拍起细碎水花",
    "flavor": "跑调也没关系，海水会接住。",
    "abilityName": "低音抚波",
    "abilityText": "登场：治疗一只友方精灵2点（不超过其原始生命）。",
    "subKind": "whale"
  },
  "spirit-025": {
    "title": "潮线信使",
    "lineage": "elemental_elf",
    "motif": "披海藻斗篷的信使踏浪奔走，手举卷曲海螺信笺",
    "flavor": "退回岸边，不代表停下。",
    "abilityName": "换潮传信",
    "abilityText": "登场：可将己方另一只精灵返回手牌；若如此做，抽1张牌。",
    "subKind": "scroll"
  },
  "spirit-026": {
    "title": "贝壳风铃",
    "lineage": "instrument_spirit",
    "motif": "串着贝壳的风铃精灵侧耳倾听，铃声凝成水环",
    "flavor": "叮的一声，浪也屏住呼吸。",
    "abilityName": "催眠铃音",
    "abilityText": "合奏：指定一只对手精灵，其下回合不能攻击。",
    "subKind": "bell"
  },
  "spirit-027": {
    "title": "浅滩回音",
    "lineage": "phantom_spirit",
    "motif": "浅滩上的半透明水影伸手回拨，涟漪倒流成弧",
    "flavor": "先听见脚步，才看见潮来。",
    "abilityName": "预演回声",
    "abilityText": "登场：本回合你打出的下一张精灵牌费用减1（最低0）。",
    "subKind": "default"
  },
  "spirit-028": {
    "title": "逆流小鲸",
    "lineage": "arcane_demon_spirit",
    "motif": "小鲸逆着水纹奋力前冲，额头挂着一串气泡",
    "flavor": "它撞过的水，会记很久。",
    "abilityName": "搁浅余波",
    "abilityText": "离场：对一只对手精灵造成1点伤害。",
    "subKind": "whale"
  },
  "spirit-029": {
    "title": "泡泡圆舞",
    "lineage": "celestial_fairy",
    "motif": "泡泡裙小精灵张开双手旋转，水泡环绕成圆舞",
    "flavor": "被泡泡抱住，手臂就软了。",
    "abilityName": "裹泡慢拍",
    "abilityText": "登场：使一只敌方精灵本回合攻击-2；将其中被减去的攻击加给此精灵，持续本回合。",
    "subKind": "default"
  },
  "spirit-030": {
    "title": "珊瑚节拍",
    "lineage": "elemental_elf",
    "motif": "珊瑚色精灵敲击分叉珊瑚棒，节拍化成水纹波",
    "flavor": "潮水退了，节奏还留在礁上。",
    "abilityName": "常在拍点",
    "abilityText": "回合开始：治疗每只友方精灵1点（不超过原始生命）。",
    "subKind": "default"
  },
  "spirit-031": {
    "title": "退潮拾音者",
    "lineage": "phantom_spirit",
    "motif": "退潮拾音者弯腰拾起浪边音符，篮中盛满水滴",
    "flavor": "浪走了，音符还留在沙上。",
    "abilityName": "拾起余音",
    "abilityText": "离场：抽1张牌，并使一只友方精灵本回合攻击+2。",
    "subKind": "default"
  },
  "spirit-032": {
    "title": "海雾提琴手",
    "lineage": "instrument_spirit",
    "motif": "海雾中的提琴手拉奏水做的琴，雾气绕身成线",
    "flavor": "曲子停了，它的本事也停了。",
    "abilityName": "雾中静音",
    "abilityText": "登场：沉默一只对手精灵。",
    "subKind": "strings"
  },
  "spirit-033": {
    "title": "涡流歌者",
    "lineage": "arcane_demon_spirit",
    "motif": "涡流歌者站在螺旋水柱中央，张口唱出环形波纹",
    "flavor": "它唱到高处，海就把客人送回家。",
    "abilityName": "卷浪送返",
    "abilityText": "登场：将一只敌方精灵返回其拥有者手牌；若其节拍数不超过2，你抽1张牌。",
    "subKind": "default"
  },
  "spirit-034": {
    "title": "深海回声鲸",
    "lineage": "phantom_spirit",
    "motif": "深蓝巨鲸精灵闭眼吟唱，声波在空中叠成同心圆",
    "flavor": "一声给海，一声给岸上的你。",
    "abilityName": "二重鲸歌",
    "abilityText": "合奏：治疗每只友方精灵2点（不超过原始生命），然后抽1张牌。",
    "subKind": "whale"
  },
  "spirit-035": {
    "title": "螺号领航员",
    "lineage": "elemental_elf",
    "motif": "螺号领航员举号角指向远方，脚边浮出小航海图",
    "flavor": "号声一响，小船自己靠岸。",
    "abilityName": "引航短号",
    "abilityText": "登场：可从手牌免费召唤一只节拍数不超过2的精灵；它不算打出精灵牌。",
    "subKind": "default"
  },
  "spirit-036": {
    "title": "涌潮双生",
    "lineage": "elemental_elf",
    "motif": "两只连体水精灵背靠背击掌，水花对称绽开",
    "flavor": "一个唱，一个答，浪就长高了。",
    "abilityName": "双声叠浪",
    "abilityText": "合奏：抽1张牌；此精灵永久+1生命上限，并治疗1点。",
    "subKind": "default"
  },
  "spirit-037": {
    "title": "静潮守望",
    "lineage": "phantom_spirit",
    "motif": "静立浅浪中的守望者张开贝壳盾，水面平如镜",
    "flavor": "不出手的时候，它在听海。",
    "abilityName": "无浪之息",
    "abilityText": "回合结束：若本回合你未打出精灵牌，抽1张牌并治疗此精灵2点。",
    "subKind": "default"
  },
  "spirit-038": {
    "title": "回潮幻影",
    "lineage": "phantom_spirit",
    "motif": "半透明幻影自水面升起，身侧叠出两层残影",
    "flavor": "你听见的第二次，是它替你再说一遍。",
    "abilityName": "重演潮影",
    "abilityText": "登场：复制本回合你上一张打出精灵的登场效果；不能复制含“复制”的效果。",
    "subKind": "default"
  },
  "spirit-039": {
    "title": "鲸落合唱团",
    "lineage": "phantom_spirit",
    "motif": "鲸形合唱团并肩浮游，喷出的水柱化作音符雨",
    "flavor": "沉下去的那一刻，整片海都在唱。",
    "abilityName": "最后的合唱",
    "abilityText": "离场：抽2张牌，并治疗每只友方精灵2点（不超过原始生命）。",
    "subKind": "whale"
  },
  "spirit-040": {
    "title": "潮汐之心澜",
    "lineage": "celestial_fairy",
    "motif": "巨大潮心精灵张开双臂，鲸与海浪环绕成心形潮环",
    "flavor": "它一睁眼，所有潮水都想起自己的名字。",
    "abilityName": "万浪归心",
    "abilityText": "登场：其他全体精灵各受1点伤害。每当另一只精灵离场，此精灵永久攻击+1。",
    "subKind": "default"
  },
  "spirit-041": {
    "title": "晨鼓雏",
    "lineage": "instrument_spirit",
    "motif": "圆胖鸡雏双爪抱小晨鼓，仰头敲击，鼓面迸出金色音符与细碎晨光",
    "flavor": "它把第一缕阳光敲成了小鼓点。",
    "abilityName": "初响",
    "abilityText": "登场：本回合己方另一只精灵攻击+1。",
    "subKind": "drum"
  },
  "spirit-042": {
    "title": "火绒雀",
    "lineage": "elemental_elf",
    "motif": "小火雀侧身展翅，尾羽燃着橙色火星，胸前绒羽蓬起，眼神灵动",
    "flavor": "羽毛落地时，还烫着一点火星。",
    "abilityName": "余烬",
    "abilityText": "离场：对对手造成1点伤害。",
    "subKind": "default"
  },
  "spirit-043": {
    "title": "节拍小鼬",
    "lineage": "elemental_elf",
    "motif": "细长小鼬踮脚摆身，双手各握短鼓棒，脚下浮起三颗金色节拍光点",
    "flavor": "一二三四，它从不数错。",
    "abilityName": "数拍",
    "abilityText": "回合开始：本回合此精灵攻击+1。",
    "subKind": "default"
  },
  "spirit-044": {
    "title": "暖芽灯",
    "lineage": "instrument_spirit",
    "motif": "圆润灯灵顶着嫩芽灯芯，双掌捧出一小团暖光，笑意温和",
    "flavor": "灯芯是嫩芽，火是暖的。",
    "abilityName": "暖芽",
    "abilityText": "登场：治疗一只友方精灵2点，不超过其原始生命。",
    "subKind": "default"
  },
  "spirit-045": {
    "title": "火星瓢虫",
    "lineage": "arcane_demon_spirit",
    "motif": "圆壳瓢虫背生橙色火纹，滚动时拖出一道细金火线，神态认真",
    "flavor": "顺着晨风，滚成一粒小火星。",
    "abilityName": "顺势",
    "abilityText": "攻击后：若你的生命高于对手，对对手造成1点伤害。",
    "subKind": "default"
  },
  "spirit-046": {
    "title": "晨铃鹿",
    "lineage": "celestial_fairy",
    "motif": "小鹿低头轻撞胸前晨铃，铃口荡开扇形金色音波，四蹄踩着光尘",
    "flavor": "铃一响，全队都精神了。",
    "abilityName": "铃动",
    "abilityText": "登场：本回合所有友方精灵攻击+1。",
    "subKind": "bell"
  },
  "spirit-047": {
    "title": "小焰鼓手",
    "lineage": "arcane_demon_spirit",
    "motif": "小鼓手腾身连击两面小鼓，鼓槌划出两道橙金弧线，头发飞扬",
    "flavor": "第二拍永远最响。",
    "abilityName": "连击拍",
    "abilityText": "攻击后：若这是己方本回合第2次攻击，抽1张牌。",
    "subKind": "drum"
  },
  "spirit-048": {
    "title": "微光火苗",
    "lineage": "arcane_demon_spirit",
    "motif": "极小火焰精灵举着一片灯罩般的薄叶，稳稳挡在身前，火苗笔直",
    "flavor": "火苗很小，却挡在最前面。",
    "abilityName": "守焰",
    "abilityText": "守护（对手必须优先攻击此精灵）。",
    "subKind": "default"
  },
  "spirit-049": {
    "title": "晨号手",
    "lineage": "instrument_spirit",
    "motif": "小小号手鼓腮吹响金橙短号，号口喷出一串光点与音符",
    "flavor": "号角一响，大家排队出发。",
    "abilityName": "起号",
    "abilityText": "登场：本回合你下一张打出的精灵费用-1，最低为1。",
    "subKind": "default"
  },
  "spirit-050": {
    "title": "绒光松鼠",
    "lineage": "elemental_elf",
    "motif": "圆尾松鼠捧着一颗小太阳般的果核，腮帮鼓起，尾巴蓬成光团",
    "flavor": "腮帮里藏着一颗小太阳。",
    "abilityName": "藏光",
    "abilityText": "合奏：此精灵永久+1生命上限，治疗1点，并获得1层护盾。",
    "subKind": "default"
  },
  "spirit-051": {
    "title": "金穗雀",
    "lineage": "celestial_fairy",
    "motif": "金穗羽毛的小雀俯身啄下，喙尖带出一点橙色火星与麦穗",
    "flavor": "一啄一个火星子。",
    "abilityName": "啄火",
    "abilityText": "登场：对一只敌方精灵造成1点伤害。",
    "subKind": "default"
  },
  "spirit-052": {
    "title": "晨焰鼓童",
    "lineage": "elemental_elf",
    "motif": "鼓童收槌而立，鼓面余晖未散，身周浮着四颗渐暗的金色音符",
    "flavor": "收拍时，鼓面还在发亮。",
    "abilityName": "收拍",
    "abilityText": "回合结束：若此精灵本回合攻击过，抽1张牌。",
    "subKind": "drum"
  },
  "spirit-053": {
    "title": "骄阳鼓王",
    "lineage": "instrument_spirit",
    "motif": "披金橙斗篷的鼓王高踞小鼓台，双槌高举，背后一轮小太阳盛放",
    "flavor": "鼓声落处，晨光炸开。",
    "abilityName": "合奏·烈日",
    "abilityText": "合奏：本回合此精灵攻击+2并获得1层护盾。",
    "subKind": "drum"
  },
  "spirit-054": {
    "title": "晨焰舞姬",
    "lineage": "celestial_fairy",
    "motif": "舞姬旋身扬袖，衣摆化作火焰环带，脚边跳动着三簇小火花",
    "flavor": "她转一圈，空气就热起来。",
    "abilityName": "旋火",
    "abilityText": "回声。登场：本回合己方一只精灵攻击+2。",
    "subKind": "default"
  },
  "spirit-055": {
    "title": "熔金铃卫",
    "lineage": "arcane_demon_spirit",
    "motif": "圆铃状护卫手持钟形盾牌，盾缘镀金，站姿沉稳，铃舌微微发光",
    "flavor": "它站着，队伍就不会散。",
    "abilityName": "铃盾",
    "abilityText": "守护。攻击后：治疗此精灵2点，不超过其原始生命。",
    "subKind": "bell"
  },
  "spirit-056": {
    "title": "曙光号令",
    "lineage": "celestial_fairy",
    "motif": "号令者举起曙光号角，身后排开数道橙色光带，如晨潮向前推涌",
    "flavor": "晨光一声令下，鼓点齐响。",
    "abilityName": "齐鸣",
    "abilityText": "登场：本回合所有友方精灵攻击+2。",
    "subKind": "default"
  },
  "spirit-057": {
    "title": "噼啪火花匠",
    "lineage": "arcane_demon_spirit",
    "motif": "火花匠蹲身敲打小铁砧，砧面溅起橙金火花，护目镜反射亮光",
    "flavor": "火花迸得越亮，它敲得越起劲。",
    "abilityName": "回火",
    "abilityText": "攻击后：若此精灵本回合受过伤害，抽1张牌并治疗此精灵1点。",
    "subKind": "default"
  },
  "spirit-058": {
    "title": "日冕鼓灵",
    "lineage": "instrument_spirit",
    "motif": "鼓灵悬于日冕环中，双槌交击，环上火舌如日珥般向外喷涌",
    "flavor": "鼓点是日珥，一圈圈抛向天空。",
    "abilityName": "日冕连击",
    "abilityText": "登场：对一只敌方精灵造成3点伤害。合奏：对另一只敌方精灵造成1点伤害。",
    "subKind": "drum"
  },
  "spirit-059": {
    "title": "晨焰巡游队",
    "lineage": "celestial_fairy",
    "motif": "三只小鼓手列队前行，领头者举旗，脚下光带连成一条晨焰之路",
    "flavor": "鼓队走过的地方，天亮得早一点。",
    "abilityName": "巡游鼓阵",
    "abilityText": "登场：本回合所有友方精灵攻击+1并获得1层护盾。",
    "subKind": "default"
  },
  "spirit-060": {
    "title": "炽阳鼓灵王",
    "lineage": "instrument_spirit",
    "motif": "巨鼓王立于破晓山巅，披风如炽阳展开，双槌落下，身后光芒成轮",
    "flavor": "它敲下第一槌，夜晚就结束了。",
    "abilityName": "破晓终章",
    "abilityText": "登场：对所有敌方精灵造成2点伤害。合奏：本回合所有友方精灵攻击+3。",
    "subKind": "drum"
  },
  "spirit-061": {
    "title": "星尘鼓童",
    "lineage": "night_spirit",
    "motif": "圆脸小精灵盘腿坐在弯月形小鼓上，双手各举一根细棒向下敲击，鼓面溅起三颗小星与云絮状音符，身体微微前倾，神情专注",
    "flavor": "第一声鼓点落下，夜空便有了节拍。",
    "abilityName": "轻点星尘",
    "abilityText": "登场：预见1（查看牌库顶1张，可将其置于牌库底）。",
    "subKind": "drum"
  },
  "spirit-062": {
    "title": "云绒守犬",
    "lineage": "elemental_elf",
    "motif": "圆滚滚的绒毛犬形精灵蹲坐在云砖上，尾巴卷成云环，胸前悬一枚月牙形软盾，双耳竖起警觉望向前方，脚边浮着两粒星尘",
    "flavor": "它把云絮团成盾，静静挡在最前面。",
    "abilityName": "云绒守护",
    "abilityText": "守护。离场：给己方另一只精灵1层护盾。",
    "subKind": "default"
  },
  "spirit-063": {
    "title": "月牙铃童",
    "lineage": "night_spirit",
    "motif": "娇小精灵侧身回望，一手摇着弯月形铃铛，一手托起飘动的银色雾带，铃口垂落细小星屑，裙摆像被风吹开的云片",
    "flavor": "铃一响，星光便替同伴挡下风。",
    "abilityName": "月铃轻响",
    "abilityText": "登场：给一只己方精灵1层护盾。",
    "subKind": "bell"
  },
  "spirit-064": {
    "title": "星轨占者",
    "lineage": "night_spirit",
    "motif": "披短斗篷的小精灵盘坐在旋转星盘中央，指尖牵起两条发光星轨，面前悬浮一枚半睁的眼形星图，长发随星流向上飘起",
    "flavor": "她把星线排成两行，读出明天的顺序。",
    "abilityName": "星轨推演",
    "abilityText": "登场：查看牌库顶2张，将其中1张置于牌库底，另一张放回牌库顶。",
    "subKind": "default"
  },
  "spirit-065": {
    "title": "云朵谱匠",
    "lineage": "celestial_fairy",
    "motif": "精灵站在蓬松云朵上，用细笔在云面画音符，云边垂下五条丝带般的云线，另一只手打着节拍，脸上带笑",
    "flavor": "云被裁成五线，风一吹就成了旋律。",
    "abilityName": "云谱合鸣",
    "abilityText": "合奏：本回合己方全体精灵攻击+1。",
    "subKind": "scroll"
  },
  "spirit-066": {
    "title": "星琴学徒",
    "lineage": "instrument_spirit",
    "motif": "精灵怀抱小竖琴半跪，拨弦的手向上抬起，琴弦散出的光丝朝同伴方向绕成半透明盾形，身体侧倾，目光明亮",
    "flavor": "每一次拨弦，都为同伴多织一层光。",
    "abilityName": "琴弦递盾",
    "abilityText": "攻击后：给己方另一只精灵1层护盾。",
    "subKind": "strings"
  },
  "spirit-067": {
    "title": "月光摇篮",
    "lineage": "night_spirit",
    "motif": "精灵蜷坐在月牙摇篮中，双手捧出柔光纱帐向前覆盖，纱帐下卧着一颗贴着创可贴的小星，摇篮边缘垂着云穗",
    "flavor": "月光把伤口抚平，像哄睡一首歌。",
    "abilityName": "月纱安眠",
    "abilityText": "守护。登场：治疗一只己方精灵2点（不超过其生命上限）。",
    "subKind": "default"
  },
  "spirit-068": {
    "title": "星屑拾荒者",
    "lineage": "night_spirit",
    "motif": "精灵背着鼓鼓的大布袋弯腰拾取地面上碎裂的星屑，袋口溢出细碎光点，一只小星趴在它肩头打盹",
    "flavor": "它把碎掉的星光捡回家，还能拼成新的。",
    "abilityName": "拾星归袋",
    "abilityText": "离场：抽1张牌。",
    "subKind": "default"
  },
  "spirit-069": {
    "title": "星云合唱团",
    "lineage": "night_spirit",
    "motif": "三只连体小精灵围成半圆张口齐唱，声波化作一圈圈同心星环向外扩散，脚下云絮随音起伏，脸颊圆润带腮红",
    "flavor": "三个声部一起呼吸，星云就亮了。",
    "abilityName": "星云齐唱",
    "abilityText": "登场：治疗己方全体精灵1点（不超过各自生命上限）。",
    "subKind": "default"
  },
  "spirit-070": {
    "title": "流星信使",
    "lineage": "night_spirit",
    "motif": "精灵踩在流星尾迹上滑行，手持封蜡信筒，筒口飘出一条缠成环的光带向前伸展，长围巾拉出流线，眼神急切",
    "flavor": "它送来的不是信，是一句“先别动”。",
    "abilityName": "流星封音",
    "abilityText": "登场：指定对手一只精灵休止（其下回合不能攻击）。",
    "subKind": "scroll"
  },
  "spirit-071": {
    "title": "银河摆渡人",
    "lineage": "night_spirit",
    "motif": "精灵站在月牙小舟船头撑长篙，舟下银河缓缓流动，船尾堆着几张漂浮的乐谱云片，斗笠边缘垂下星串",
    "flavor": "渡船不收船费，只收一段旧旋律。",
    "abilityName": "换桨渡星",
    "abilityText": "登场：可弃1张手牌；若如此做，抽2张牌。",
    "subKind": "default"
  },
  "spirit-072": {
    "title": "星穹卫戍",
    "lineage": "night_spirit",
    "motif": "高大精灵双臂张开撑起半球形星穹，穹面缀满光点，脚下云砖层层铺开，肩甲为半透明月牙，站姿稳健",
    "flavor": "它张开穹顶，把整支合唱队罩进星壳。",
    "abilityName": "穹顶护佑",
    "abilityText": "守护。登场：己方其他精灵各获得1层护盾。",
    "subKind": "default"
  },
  "spirit-073": {
    "title": "月蚀咏者",
    "lineage": "phantom_spirit",
    "motif": "精灵半张脸隐在月蚀阴影中，抬手按住一枚发黑的音符，音符表面裂开细纹并溢出灰雾，另一手垂下不动",
    "flavor": "它的低音盖过来，别人的歌就停了。",
    "abilityName": "蚀声静默",
    "abilityText": "登场：沉默对手一只精灵（移除其所有能力，保留现有数值）。",
    "subKind": "default"
  },
  "spirit-074": {
    "title": "星环占卜师",
    "lineage": "night_spirit",
    "motif": "精灵盘坐在悬浮星环正中，手指轻拨环上光珠，身后浮着一枚小沙漏云，长发分成两缕缠住环缘缓缓转动",
    "flavor": "每天清晨，她先看一眼星环再开口。",
    "abilityName": "环上低语",
    "abilityText": "回合开始：预见1（查看牌库顶1张，可将其置于牌库底）。",
    "subKind": "default"
  },
  "spirit-075": {
    "title": "云鲸合唱者",
    "lineage": "celestial_fairy",
    "motif": "鲸形云精灵浮游半空，胸鳍张开成弧形，口中吐出环形声波，声波上挂着露珠状光点，尾部卷起细碎云花",
    "flavor": "云鲸一开口，整片天空都替它撑伞。",
    "abilityName": "鲸歌护唱",
    "abilityText": "合奏：给己方全体精灵各1层护盾。",
    "subKind": "whale"
  },
  "spirit-076": {
    "title": "星辉盾卫",
    "lineage": "night_spirit",
    "motif": "精灵单膝跪地举起圆盾，盾面星纹正在炸裂，碎片向外飞散成尖锐光针，另一手握拳撑地，目光沉着",
    "flavor": "盾碎的一瞬，星光会替你回一句话。",
    "abilityName": "碎盾反击",
    "abilityText": "守护。此精灵的护盾被攻击抵消后，对攻击者造成2点伤害。",
    "subKind": "default"
  },
  "spirit-077": {
    "title": "流星预言家",
    "lineage": "night_spirit",
    "motif": "精灵悬浮空中，三条发光星轨在掌心交叉，指尖夹起其中一颗小星，另两颗缓缓下沉，长袍下摆散成星尘",
    "flavor": "三颗流星里，她只留下最亮的那条路。",
    "abilityName": "三线择星",
    "abilityText": "登场：查看牌库顶3张，选1张加入手牌，其余置于牌库底。",
    "subKind": "default"
  },
  "spirit-078": {
    "title": "星海回响者",
    "lineage": "phantom_spirit",
    "motif": "半透明精灵与另一只精灵的轮廓重叠，胸前螺旋贝壳发出同心波环，边缘泛起虚影与重影，双手向前张开",
    "flavor": "它学谁像谁，连光都照着学一遍。",
    "abilityName": "回声叠影",
    "abilityText": "登场：复制己方另一只精灵的登场效果；不能复制含“复制”的效果。",
    "subKind": "default"
  },
  "spirit-079": {
    "title": "星渊守梦者",
    "lineage": "night_spirit",
    "motif": "精灵展开宽大羽翼遮住一颗沉睡的小星，翼下悬浮月牙形护罩，身体低伏如守夜，尾羽垂落成星屑帘幕",
    "flavor": "它守着梦的入口，不让任何星光熄灭。",
    "abilityName": "梦渊覆羽",
    "abilityText": "守护。登场：治疗一只己方精灵4点，并给它1层护盾。",
    "subKind": "default"
  },
  "spirit-080": {
    "title": "星歌女王",
    "lineage": "night_spirit",
    "motif": "女王精灵立于星轨王座前，双手张开牵引环形乐谱星河，裙摆垂落成云海，发间悬着三颗小行星缓缓旋转",
    "flavor": "当所有声音终于同调，星海便齐声回唱。",
    "abilityName": "宇宙和声",
    "abilityText": "登场：己方全体精灵各获得1层护盾，本回合攻击+2。对手不能以效果查看你的手牌。",
    "subKind": "default"
  },
  "spirit-081": {
    "title": "泡泡糖变奏",
    "lineage": "celestial_fairy",
    "motif": "小精灵鼓起腮帮吹出巨大粉色泡泡，泡泡里浮着薄荷色音符，尾巴卷成变调符号",
    "flavor": "吹大一点，音就高一点。",
    "abilityName": "泡泡变调",
    "abilityText": "登场：选择一只友方精灵，其本回合攻击+1。",
    "subKind": "default"
  },
  "spirit-082": {
    "title": "糖霜小鼓",
    "lineage": "instrument_spirit",
    "motif": "圆滚滚小鼓手精灵抱着糖霜小鼓，鼓槌高举，脚下散落薄荷色糖粒与跳动的音符",
    "flavor": "敲碎了也要响完最后一下。",
    "abilityName": "糖霜脆响",
    "abilityText": "离场：抽1张牌，然后弃1张牌。",
    "subKind": "drum"
  },
  "spirit-083": {
    "title": "梦里小鹿",
    "lineage": "night_spirit",
    "motif": "睡眼小鹿精灵踮着蹄子，鹿角挂着半透明梦境泡泡，颈间围着一条薄荷色围巾",
    "flavor": "它把梦折成软垫，垫在别人脚下。",
    "abilityName": "梦境安眠",
    "abilityText": "登场：治疗一只友方精灵2点，治疗不超过其原始生命。",
    "subKind": "default"
  },
  "spirit-084": {
    "title": "折纸小号",
    "lineage": "instrument_spirit",
    "motif": "折纸小号手精灵由彩纸折成，仰头吹奏，喇叭口飘出珊瑚粉色纸屑音符",
    "flavor": "纸做的号，吹出真响。",
    "abilityName": "纸声齐奏",
    "abilityText": "合奏：若此精灵有护盾，本回合攻击+3；否则获得1层护盾。",
    "subKind": "default"
  },
  "spirit-085": {
    "title": "变调松鼠",
    "lineage": "elemental_elf",
    "motif": "松鼠精灵尾巴卷着旋转的变调旋钮，怀里抱着橡果形音符，身体微微前倾",
    "flavor": "先把音调拧松，后面才好接。",
    "abilityName": "降调预备",
    "abilityText": "登场：本回合你打出的下一张精灵牌费用-1，最低为0。",
    "subKind": "default"
  },
  "spirit-086": {
    "title": "彩色八音盒",
    "lineage": "instrument_spirit",
    "motif": "八音盒精灵端坐如小盒，掀开的盖子露出旋转的小舞者，四周环绕薄荷色光点",
    "flavor": "它不打架，它只是把曲子修补好。",
    "abilityName": "糖盒守护",
    "abilityText": "守护。回合结束：可将此精灵的护盾移给己方另一只精灵；若成功转移，抽1张牌。",
    "subKind": "bell"
  },
  "spirit-087": {
    "title": "绒梦刺猬",
    "lineage": "night_spirit",
    "motif": "圆软刺猬精灵缩成一团绒毛球，背上插着细小彩色音叉，鼻尖顶着一颗星形糖",
    "flavor": "刺很软，节奏很硬。",
    "abilityName": "绒球回弹",
    "abilityText": "攻击后：选择另一只友方精灵，其本回合攻击+1。",
    "subKind": "default"
  },
  "spirit-088": {
    "title": "回音蜗牛",
    "lineage": "phantom_spirit",
    "motif": "蜗牛精灵背着螺旋贝壳，壳口一圈圈荡出珊瑚粉色回声波纹，触角轻摆",
    "flavor": "走得慢，回声却先到。",
    "abilityName": "回声螺旋",
    "abilityText": "登场：选择一只友方精灵，给予其1层护盾。",
    "subKind": "default"
  },
  "spirit-089": {
    "title": "变奏小熊",
    "lineage": "arcane_demon_spirit",
    "motif": "小熊精灵抱着比自己还大的变奏琴键，一脚踏起，围巾被音符风吹得飘起",
    "flavor": "踩准了，就多一段旋律。",
    "abilityName": "变奏脚步",
    "abilityText": "攻击后：可将1张手牌置于牌库底；若如此做，抽1张牌。",
    "subKind": "default"
  },
  "spirit-090": {
    "title": "玻璃糖纸蝶",
    "lineage": "celestial_fairy",
    "motif": "蝶翼由彩色玻璃糖纸拼成，半透明反光，翼上浮着细小薄荷色乐谱，停于指尖",
    "flavor": "翅膀一翻，光就换了个颜色。",
    "abilityName": "糖纸折光",
    "abilityText": "合奏：将己方一只精灵变为纸蝶：本回合攻击变为1，获得1层护盾；回合结束恢复攻击。",
    "subKind": "default"
  },
  "spirit-091": {
    "title": "梦游水母",
    "lineage": "phantom_spirit",
    "motif": "水母精灵漂浮半空，伞盖像薄纱灯罩，触须垂成琴弦，闭眼轻轻摆动",
    "flavor": "被它碰过的人，都要打个哈欠。",
    "abilityName": "梦游漂移",
    "abilityText": "攻击后：若被攻击的敌方精灵存活，其下回合休止。",
    "subKind": "jelly"
  },
  "spirit-092": {
    "title": "泡泡章鱼",
    "lineage": "arcane_demon_spirit",
    "motif": "章鱼精灵八条腕各卷一枚小泡泡，泡泡里映着不同表情，正中央一只眨了眨眼",
    "flavor": "每个泡泡里都藏着一个走音。",
    "abilityName": "泡泡乱弹",
    "abilityText": "登场：对一只敌方精灵造成2点伤害。",
    "subKind": "default"
  },
  "spirit-093": {
    "title": "梦境长颈鹿",
    "lineage": "night_spirit",
    "motif": "长颈鹿精灵伸长脖子，把头探进一朵梦中云里，脖子上绕着薄荷色音符串",
    "flavor": "它把头伸进别人的梦里，轻轻按下暂停。",
    "abilityName": "长颈梦探",
    "abilityText": "登场：选择一只敌方精灵，其下回合休止。",
    "subKind": "default"
  },
  "spirit-094": {
    "title": "双生镜灵",
    "lineage": "phantom_spirit",
    "motif": "镜面小精灵半边身体是珊瑚粉半边薄荷绿，手持一面小圆镜，镜中倒影相反",
    "flavor": "它不学曲子，它学你。",
    "abilityName": "镜面摹写",
    "abilityText": "登场：选择己方另一只精灵，此精灵的攻击永久变为与它当前攻击相同。",
    "subKind": "default"
  },
  "spirit-095": {
    "title": "倒带小鹿",
    "lineage": "elemental_elf",
    "motif": "小鹿精灵回头张望，鹿角缠着一条倒转的录音带，蹄下浮起往回飘的音符",
    "flavor": "回头不是为了后悔，是为了再来一次。",
    "abilityName": "倒带重温",
    "abilityText": "离场：可将己方弃牌堆中另一张本回合打出的精灵牌返回手牌。",
    "subKind": "default"
  },
  "spirit-096": {
    "title": "变奏狐狸",
    "lineage": "elemental_elf",
    "motif": "狐狸精灵侧身而立，尾巴分成两色两形，前爪托着一枚上下颠倒的音符",
    "flavor": "强弱从来不是固定的，看它怎么翻。",
    "abilityName": "交错变奏",
    "abilityText": "合奏：永久交换己方另一只精灵的攻击与当前生命，其生命上限变为交换后的生命。",
    "subKind": "fox"
  },
  "spirit-097": {
    "title": "棉花糖巨鲸",
    "lineage": "arcane_demon_spirit",
    "motif": "云朵般的巨鲸精灵缓缓游动，喷气孔冒出棉花糖云雾，腹下挂着几串小铃铛",
    "flavor": "谁都没打扰它，它就多唱一段。",
    "abilityName": "云朵摇篮",
    "abilityText": "回合结束：若此精灵本回合未受到伤害，给予其1层护盾并抽1张牌。",
    "subKind": "whale"
  },
  "spirit-098": {
    "title": "万花筒独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "独角兽精灵昂首而立，角尖旋转出万花筒光斑，鬃毛像彩纸层层翻卷",
    "flavor": "角一转，整支乐队都换了衣裳。",
    "abilityName": "万花折射",
    "abilityText": "登场：选择至多两只己方其他精灵，各给予1层护盾，并使其本回合攻击+2。",
    "subKind": "unicorn"
  },
  "spirit-099": {
    "title": "回声合唱团",
    "lineage": "phantom_spirit",
    "motif": "三只小精灵叠成一座合唱塔，张口齐唱，声波在头顶汇成一朵薄荷色花",
    "flavor": "一个人起头，一百个人跟上。",
    "abilityName": "合唱渐强",
    "abilityText": "登场：本回合你此后每打出一张精灵牌，此精灵永久攻击+1；此效果在本回合结束、此精灵被沉默或离场时结束。",
    "subKind": "default"
  },
  "spirit-100": {
    "title": "斑斓兽王",
    "lineage": "arcane_demon_spirit",
    "motif": "兽王精灵披着斑驳拼布披风，头顶冠冕由许多小音符组成，昂首立于光斑之中",
    "flavor": "它一声令下，所有跑调的都安静下来。",
    "abilityName": "王者变奏",
    "abilityText": "登场：选择一只敌方精灵，沉默它并使其下回合休止。回合结束：若此精灵本回合攻击过，抽1张牌。",
    "subKind": "default"
  },
  "spirit-101": {
    "title": "芽冠独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "嫩绿小独角兽顶着发芽木角，用前蹄轻点叶形铃片",
    "flavor": "愿望像新叶，先给伙伴留一个位置。",
    "abilityName": "新芽许愿",
    "abilityText": "登场：若己方有另一只森弦精灵，治疗己方玩家2点。",
    "subKind": "unicorn"
  },
  "spirit-102": {
    "title": "苔毯飞马",
    "lineage": "unicorn_pegasus",
    "motif": "披苔藓小毯的奶油白飞马，宽叶形翅膀卷起落叶",
    "flavor": "落叶织成的软毯，飞起来也不会散。",
    "abilityName": "轻羽接力",
    "abilityText": "离场：若己方有另一只精灵，使其中节拍数最低的一只永久+2生命上限，并治疗2点；并列时任选。",
    "subKind": "pegasus"
  },
  "spirit-103": {
    "title": "蕨羽飞马",
    "lineage": "unicorn_pegasus",
    "motif": "薄荷绿飞马有卷蕨形羽翼，低头给一朵小花遮雨，颈挂木质拨片",
    "flavor": "翅膀收拢，就像两把给花遮雨的伞。",
    "abilityName": "叶下小憩",
    "abilityText": "攻击后：若此精灵有护盾，移除该护盾并治疗己方玩家3点。",
    "subKind": "pegasus"
  },
  "spirit-104": {
    "title": "木铃独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "圆润木纹独角兽的角上挂着三只小木铃，前蹄扬起轻快踏步",
    "flavor": "木铃响三下，林间朋友就到齐了。",
    "abilityName": "林间点名",
    "abilityText": "合奏：若己方场上恰有3只精灵，抽1张牌并治疗此精灵1点。",
    "subKind": "unicorn"
  },
  "spirit-105": {
    "title": "柳风飞马",
    "lineage": "unicorn_pegasus",
    "motif": "柳条尾巴的浅绿飞马侧飞，羽毛间夹着叶片，嘴衔小叶笛",
    "flavor": "每片飞来的柳叶都带着一小段旋律。",
    "abilityName": "顺风递叶",
    "abilityText": "登场：可将1张森弦手牌明示后置于牌库底；若如此做，使己方另一只精灵永久攻击+2。",
    "subKind": "pegasus"
  },
  "spirit-106": {
    "title": "果露独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "淡杏白独角兽的短角托着果冻露珠，围着浆果围巾，身侧漂浮叶碗",
    "flavor": "它总把最甜的露珠留到合奏结束。",
    "abilityName": "分一半甜",
    "abilityText": "回合结束：若此精灵当前生命等于生命上限且你有至少2张手牌，治疗己方玩家2点。",
    "subKind": "unicorn"
  },
  "spirit-107": {
    "title": "橡冠飞马",
    "lineage": "unicorn_pegasus",
    "motif": "戴橡果头盔的草绿飞马，橡叶羽翼向前护住小木鼓",
    "flavor": "圆圆的橡果头盔挡不住它的好奇心。",
    "abilityName": "橡叶编队",
    "abilityText": "守护。登场：若己方另一只精灵有守护，使此精灵永久攻击+1。",
    "subKind": "pegasus"
  },
  "spirit-108": {
    "title": "月桂独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "象牙白独角兽的月桂枝角托着圆环木琴，蹄边长出幼苗",
    "flavor": "它经过的草地，总会多长出一株新苗。",
    "abilityName": "归林礼物",
    "abilityText": "离场：将己方弃牌堆中另一张节拍数为1的精灵牌放到牌库顶；若没有，则治疗己方玩家2点。",
    "subKind": "unicorn"
  },
  "spirit-109": {
    "title": "竹节摇摇",
    "lineage": "tree_spirit",
    "motif": "竹节身体的圆鼓精灵摇晃两片叶形响板",
    "flavor": "它摇得很慢，伙伴却总能踩准拍子。",
    "abilityName": "慢拍伴奏",
    "abilityText": "回合开始：若此精灵攻击为0，使己方另一只精灵本回合攻击+2。",
    "subKind": "default"
  },
  "spirit-110": {
    "title": "松果邮差",
    "lineage": "tree_spirit",
    "motif": "松果小邮差背着叶片信包，举起一枚拨片形邮票",
    "flavor": "信封里没有字，只有朋友最熟悉的节奏。",
    "abilityName": "叶信回寄",
    "abilityText": "登场：查看牌库顶1张；若它是森弦精灵，可明示后加入手牌，否则放回牌库顶。",
    "subKind": "scroll"
  },
  "spirit-111": {
    "title": "藤圈蜗牛",
    "lineage": "elemental_elf",
    "motif": "藤环蜗牛背着年轮鼓壳，触角末端是两颗发光嫩芽",
    "flavor": "壳上的一圈圈，都是认真听过的歌。",
    "abilityName": "小小年轮",
    "abilityText": "每当此精灵的护盾被抵消，永久+1生命上限，并治疗1点。",
    "subKind": "default"
  },
  "spirit-112": {
    "title": "叶脉鹿灯",
    "lineage": "celestial_fairy",
    "motif": "叶片拼成的小鹿灯精灵，鹿角化为两根柔软弦线",
    "flavor": "叶脉灯亮起，迷路的节拍就找到家了。",
    "abilityName": "微光让路",
    "abilityText": "登场：可移除己方另一只精灵的休止；若成功移除，给予它1层护盾。",
    "subKind": "default"
  },
  "spirit-113": {
    "title": "蕈绒雨伞",
    "lineage": "tree_spirit",
    "motif": "绒毛菌伞精灵撑开宽伞，伞下悬着露珠风铃",
    "flavor": "一场小雨，足够长出整片和声。",
    "abilityName": "雨后长高",
    "abilityText": "回合结束：若本回合己方至少有2只精灵被治疗过，使己方一只精灵永久+2生命上限，并治疗2点。",
    "subKind": "default"
  },
  "spirit-114": {
    "title": "铃薯搬运工",
    "lineage": "elemental_elf",
    "motif": "圆胖铃薯精灵推着一辆叶轮小车，车里装着空心花盆鼓",
    "flavor": "它搬走的不是花盆，是给下一次发芽留的位置。",
    "abilityName": "换个盆住",
    "abilityText": "登场：可将己方另一只精灵返回手牌；若如此做，此精灵永久+3生命上限，并治疗3点。",
    "subKind": "bell"
  },
  "spirit-115": {
    "title": "根须织谱师",
    "lineage": "tree_spirit",
    "motif": "根须精灵坐在苔垫上编织叶片曲谱，身旁木梭如拨片",
    "flavor": "谱上的空白，正好让新芽钻出来。",
    "abilityName": "留白成谱",
    "abilityText": "合奏：若你的手牌不超过2张，抽2张牌；否则治疗己方全体精灵1点。",
    "subKind": "scroll"
  },
  "spirit-116": {
    "title": "茶芽合唱狐",
    "lineage": "tree_spirit",
    "motif": "茶绿色小狐狸端着叶杯，尾巴卷成茶芽形，胸前挂小铃",
    "flavor": "唱完一段，就给嗓子一点温柔。",
    "abilityName": "清香回甘",
    "abilityText": "攻击后：若被攻击的敌方精灵已离场，治疗己方所有精灵2点。",
    "subKind": "fox"
  },
  "spirit-117": {
    "title": "林隙钟摆",
    "lineage": "instrument_spirit",
    "motif": "树枝钟摆精灵悬在小拱门中，钟锤是一枚温润木拨片",
    "flavor": "它停下一拍，整片森林都能喘口气。",
    "abilityName": "借一拍阴凉",
    "abilityText": "回合开始：可使此精灵本回合不能攻击；若如此做，给予己方其他精灵各1层护盾。",
    "subKind": "bell"
  },
  "spirit-118": {
    "title": "青苔调律师",
    "lineage": "tree_spirit",
    "motif": "长苔须的圆木调律师用叶形扳手调整小吉他琴钮",
    "flavor": "有些走音，只需要多听一会儿。",
    "abilityName": "重新生长",
    "abilityText": "登场：使己方一只精灵的当前生命恢复到生命上限；若恢复至少3点，使它永久攻击+2。",
    "subKind": "default"
  },
  "spirit-119": {
    "title": "山谷树琴",
    "lineage": "tree_spirit",
    "motif": "树根长成拱形巨琴的温和精灵，弦上坐着两枚嫩芽",
    "flavor": "山谷不会催促，只把你的音符轻轻送回来。",
    "abilityName": "谷中回响",
    "abilityText": "回声。登场：选择己方至多两只其他精灵，各永久+1生命上限并治疗2点。",
    "subKind": "strings"
  },
  "spirit-120": {
    "title": "四季巡林者",
    "lineage": "tree_spirit",
    "motif": "四季叶冠的温柔树人背着小吉他，四只叶形光点围成圆圈",
    "flavor": "春芽、夏荫、秋叶、冬枝，都记得它的歌。",
    "abilityName": "一年四次问候",
    "abilityText": "登场：依次选至多4只不同的己方精灵。第一只永久攻击+2；第二只永久生命上限+2并治疗2；第三只获得1层护盾；第四只治疗4。未选的项跳过。",
    "subKind": "default"
  },
  "spirit-121": {
    "title": "贝光独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "珍珠白独角兽长着螺旋贝壳角，耳边捧一只蓝色海螺",
    "flavor": "贝壳贴近耳朵时，海会唱得更轻。",
    "abilityName": "贝里藏歌",
    "abilityText": "登场：可将1张手牌置于牌库底；若如此做，查看牌库顶2张并按你选择的顺序放回牌库顶。",
    "subKind": "unicorn"
  },
  "spirit-122": {
    "title": "浪鬃飞马",
    "lineage": "unicorn_pegasus",
    "motif": "天蓝飞马的海浪鬃毛翻起小水花，羽翼像扇形贝壳",
    "flavor": "浪尖刚刚抬头，它已经踩上了下一拍。",
    "abilityName": "踏浪传拍",
    "abilityText": "离场：若这是本回合己方第1只离场的精灵，抽1张牌。",
    "subKind": "pegasus"
  },
  "spirit-123": {
    "title": "泡沫独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "薄荷蓝独角兽的短透明角吹出一串小泡泡，泡泡里是贝铃",
    "flavor": "每个泡泡都替朋友保管一段快乐。",
    "abilityName": "泡泡口袋",
    "abilityText": "合奏：可将己方另一只节拍数为1的精灵返回手牌；若如此做，治疗己方玩家2点。",
    "subKind": "unicorn"
  },
  "spirit-124": {
    "title": "珊瑚飞马",
    "lineage": "unicorn_pegasus",
    "motif": "粉珊瑚羽翼的蓝白飞马，前蹄轻推一只透明护罩",
    "flavor": "羽翼一转，泡泡伞就到了最需要的人头上。",
    "abilityName": "珊瑚换位",
    "abilityText": "登场：选择己方两只其他精灵；可交换它们的护盾状态（有或无）。",
    "subKind": "pegasus"
  },
  "spirit-125": {
    "title": "蓝湾独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "蓝湾色独角兽有水晶短角，尾巴拖着一条柔软波纹丝带",
    "flavor": "潮水回来之前，它会把贝壳排成整齐的一行。",
    "abilityName": "小湾缓流",
    "abilityText": "攻击后：若本回合有精灵被返回手牌，使此精灵永久+1生命上限，并治疗1点。",
    "subKind": "unicorn"
  },
  "spirit-126": {
    "title": "云潮飞马",
    "lineage": "unicorn_pegasus",
    "motif": "云白飞马的浅蓝羽翼托着一小片云，颈边悬鲸尾口琴",
    "flavor": "它把低低的云带回来，给大海盖一床轻被。",
    "abilityName": "带云返航",
    "abilityText": "登场：若你的手牌至少5张，本回合你下一张潮汐精灵牌费用减2（最低1）。",
    "subKind": "pegasus"
  },
  "spirit-127": {
    "title": "珍珠独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "珍珠色独角兽用螺旋角拨动一根水弦，水下透出三颗圆珠",
    "flavor": "说过的好话，海都会磨成圆圆的珍珠。",
    "abilityName": "珍珠留声",
    "abilityText": "离场：查看牌库顶3张，可将其中1张潮汐精灵牌明示后加入手牌，其余按你选择的顺序放回牌库顶。",
    "subKind": "unicorn"
  },
  "spirit-128": {
    "title": "旋涡飞马",
    "lineage": "unicorn_pegasus",
    "motif": "青蓝飞马盘旋在小旋涡上，羽毛和水流组成圆舞轨迹",
    "flavor": "它绕一圈，急急的水流就唱成了圆舞曲。",
    "abilityName": "涡心转调",
    "abilityText": "回声。登场：将牌库顶1张置于牌库底，再使一只敌方精灵本回合攻击-1。",
    "subKind": "pegasus"
  },
  "spirit-129": {
    "title": "漂流瓶鼓手",
    "lineage": "instrument_spirit",
    "motif": "透明漂流瓶小鼓手用木塞作帽，敲着瓶身，瓶内是卷起的音浪",
    "flavor": "漂流的瓶子里，装着给下一位鼓手的开场白。",
    "abilityName": "瓶中便笺",
    "abilityText": "登场：若你没有手牌，抽2张牌。",
    "subKind": "drum"
  },
  "spirit-130": {
    "title": "软浪海獭",
    "lineage": "elemental_elf",
    "motif": "仰躺海獭精灵抱着贝壳鼓，身下是一圈软蓝浪花",
    "flavor": "漂到哪里，都带着自己的小小鼓台。",
    "abilityName": "抱紧浪花",
    "abilityText": "守护。此精灵被返回手牌时，治疗己方玩家1点。",
    "subKind": "default"
  },
  "spirit-131": {
    "title": "水滴滑音蛙",
    "lineage": "elemental_elf",
    "motif": "水滴形小青蛙沿水弦滑行，脚边的水珠像阶梯",
    "flavor": "它从来不跳过节拍，只是轻轻滑到下一拍。",
    "abilityName": "半步滑行",
    "abilityText": "登场：可使己方另一只精灵永久攻击-1；若实际减去1点，使一只敌方精灵休止。",
    "subKind": "default"
  },
  "spirit-132": {
    "title": "滩涂拨浪蟹",
    "lineage": "elemental_elf",
    "motif": "小螃蟹用贝壳拨片在沙上划出不成字的波浪纹",
    "flavor": "潮来之前，沙上的歌总能唱完最后一句。",
    "abilityName": "沙上写歌",
    "abilityText": "合奏：查看对手牌库顶1张并放回；若它节拍数至少5，抽1张牌。",
    "subKind": "default"
  },
  "spirit-133": {
    "title": "海盐风琴鱼",
    "lineage": "instrument_spirit",
    "motif": "长着折扇风琴鱼鳍的圆鱼精灵，身边盐晶闪着蓝白光",
    "flavor": "风琴一呼一吸，海盐也变得柔软。",
    "abilityName": "一咸一甜",
    "abilityText": "回合结束：若你的手牌张数少于对手，抽1张牌；否则治疗己方玩家2点。",
    "subKind": "strings"
  },
  "spirit-134": {
    "title": "水母谱灯",
    "lineage": "phantom_spirit",
    "motif": "透明水母灯罩下垂着细丝水弦，灯罩里是四颗蓝色光球",
    "flavor": "每根触须都照亮一条可以重来的旋律。",
    "abilityName": "灯下挑选",
    "abilityText": "登场：查看牌库顶4张，将其中至多1张节拍数为2的精灵牌明示后加入手牌，其余置于牌库底。",
    "subKind": "jelly"
  },
  "spirit-135": {
    "title": "潮间折扇",
    "lineage": "celestial_fairy",
    "motif": "贝壳折扇化成的精灵展开层层蓝绿色扇页，围着水绸带",
    "flavor": "有时把折扇收起来，才听得见海风。",
    "abilityName": "开合有时",
    "abilityText": "回合开始：若此精灵当前生命不超过3，返回己方手牌，并治疗己方玩家3点。",
    "subKind": "default"
  },
  "spirit-136": {
    "title": "鲸尾领唱员",
    "lineage": "elemental_elf",
    "motif": "小鲸尾领唱精灵挥动指挥棒，水流卷起一只小贝铃",
    "flavor": "领唱不是唱得最响，而是给伙伴留出开口的拍子。",
    "abilityName": "交换声部",
    "abilityText": "登场：可将己方另一只精灵返回手牌；若如此做，本回合你下一张精灵牌费用减3（最低1）。",
    "subKind": "whale"
  },
  "spirit-137": {
    "title": "海市琴匣",
    "lineage": "instrument_spirit",
    "motif": "幻影琴匣精灵的盒盖打开成蓝色小舞台，贝壳聚光灯温柔照下",
    "flavor": "舞台借你一晚，掌声会跟你回家。",
    "abilityName": "借来的舞台",
    "abilityText": "合奏：可从手牌免费召唤一只节拍数为1的精灵；若成功召唤，回合结束将它返回手牌（若仍在场）。",
    "subKind": "strings"
  },
  "spirit-138": {
    "title": "远洋回音鸥",
    "lineage": "phantom_spirit",
    "motif": "海鸥精灵披着水蓝围巾，双翼夹着两个贝壳音匣",
    "flavor": "它飞得很远，却从不忘记起点的那段旋律。",
    "abilityName": "带歌归巢",
    "abilityText": "登场：从己方弃牌堆选择至多2张节拍数不同的精灵牌，置于牌库顶，顺序由你决定。",
    "subKind": "default"
  },
  "spirit-139": {
    "title": "涟漪双桨",
    "lineage": "instrument_spirit",
    "motif": "两只圆水灵合成的双桨精灵划着贝壳小船，水纹像同心圆",
    "flavor": "两支桨不必一起落下，也能划出同一条曲线。",
    "abilityName": "同舟摇摆",
    "abilityText": "回声。登场：可将己方另一只精灵返回手牌；若如此做，对一只敌方精灵造成等于被返回精灵节拍数的伤害，最多4点。",
    "subKind": "default"
  },
  "spirit-140": {
    "title": "环海大合唱",
    "lineage": "celestial_fairy",
    "motif": "巨大的温和海螺精灵环抱一圈蓝绿潮水，贝口吹出宽阔音浪",
    "flavor": "海的这一边唱起，另一边总会有人接住。",
    "abilityName": "潮声绕一圈",
    "abilityText": "登场：双方各将自己场上一只节拍数最低的精灵返回手牌（并列自选）。你抽2张牌，本回合你下一张精灵牌费用减2（最低1）。",
    "subKind": "default"
  },
  "spirit-141": {
    "title": "火绒独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "暖杏色独角兽长着圆钝火绒角，蹄下亮起无害小火星",
    "flavor": "第一拍不必响，只要让手指暖起来。",
    "abilityName": "温暖的第一拍",
    "abilityText": "攻击后：若这是本回合己方第1次攻击，治疗己方玩家1点。",
    "subKind": "unicorn"
  },
  "spirit-142": {
    "title": "晨霞飞马",
    "lineage": "unicorn_pegasus",
    "motif": "晨霞粉橙飞马张开金色短翼，嘴衔一枚铜色小号嘴",
    "flavor": "黎明再慢，也会先替你点亮一根琴弦。",
    "abilityName": "霞光传令",
    "abilityText": "登场：若己方玩家生命不超过10，使己方另一只精灵本回合攻击+2。",
    "subKind": "pegasus"
  },
  "spirit-143": {
    "title": "金蹄独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "金蹄奶油白独角兽踏着三块圆圆木节拍板，鬃毛像金穗",
    "flavor": "金蹄落下的三声，正好是一段小舞步。",
    "abilityName": "数到第三拍",
    "abilityText": "攻击后：若这是己方本回合第3次攻击，对对手造成2点伤害。",
    "subKind": "unicorn"
  },
  "spirit-144": {
    "title": "日铃飞马",
    "lineage": "unicorn_pegasus",
    "motif": "日光黄飞马的羽翼挂着圆铃，前蹄抱住一面轻巧小鼓",
    "flavor": "铃声响起时，它总先向朋友眨眨眼。",
    "abilityName": "响亮的招呼",
    "abilityText": "合奏：若己方本回合还未攻击，使己方全体精灵本回合攻击+1。",
    "subKind": "pegasus"
  },
  "spirit-145": {
    "title": "杏光独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "杏白独角兽头顶一枚温润琥珀角，靠在圆蒲团上拨小吉他",
    "flavor": "休息好，再弹一小段也来得及。",
    "abilityName": "小憩之后",
    "abilityText": "登场：使己方一只当前生命等于生命上限的其他精灵本回合攻击+3。",
    "subKind": "unicorn"
  },
  "spirit-146": {
    "title": "风火飞马",
    "lineage": "unicorn_pegasus",
    "motif": "金橙飞马有风车状羽翼，尾巴拖着暖红绸带，轻快奔跑",
    "flavor": "跑在前面的时候，也会回头等朋友。",
    "abilityName": "追上节拍",
    "abilityText": "回合结束：若此精灵本回合攻击过且己方没有其他精灵攻击过，使此精灵永久攻击+1。",
    "subKind": "pegasus"
  },
  "spirit-147": {
    "title": "蜜焰独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "蜂蜜黄独角兽的短角像一滴琥珀糖，抱着蜂巢形拇指琴",
    "flavor": "它的高音像一勺蜂蜜，暖暖地落下来。",
    "abilityName": "蜂蜜暖音",
    "abilityText": "攻击后：若此精灵当前生命不超过2，治疗己方玩家3点。",
    "subKind": "unicorn"
  },
  "spirit-148": {
    "title": "曙翼飞马",
    "lineage": "unicorn_pegasus",
    "motif": "浅金飞马的宽羽翼像日出扇面，颈上绕着橙色编织围巾",
    "flavor": "天亮以后，它就把风留给还没出发的人。",
    "abilityName": "晨风护航",
    "abilityText": "守护。回合结束：若此精灵本回合攻击过，使己方另一只精灵永久攻击+1。",
    "subKind": "pegasus"
  },
  "spirit-149": {
    "title": "铜铃小獾",
    "lineage": "elemental_elf",
    "motif": "短腿小獾精灵举着铜铃槌，身穿杏色围兜",
    "flavor": "敲敲木台，下一位小乐手就知道该出场了。",
    "abilityName": "敲醒木台",
    "abilityText": "离场：使己方一只尚未攻击的精灵本回合攻击+2。",
    "subKind": "bell"
  },
  "spirit-150": {
    "title": "火花踢踏兔",
    "lineage": "arcane_demon_spirit",
    "motif": "暖橙兔精灵穿圆头踢踏鞋，耳朵绑着小木响板",
    "flavor": "左脚问一句，右脚轻轻答。",
    "abilityName": "左右脚问答",
    "abilityText": "登场：若己方另一只精灵本回合攻击过，抽1张牌并使此精灵本回合不能攻击。",
    "subKind": "default"
  },
  "spirit-151": {
    "title": "南瓜暖鼓",
    "lineage": "instrument_spirit",
    "motif": "小南瓜鼓精灵肚皮圆圆，木鼓槌末端包着柔软绒布",
    "flavor": "敲得再急，它的鼓声也是暖的。",
    "abilityName": "鼓肚余温",
    "abilityText": "守护。每当此精灵受到正数伤害并存活，治疗己方玩家1点；每回合最多触发1次。",
    "subKind": "drum"
  },
  "spirit-152": {
    "title": "纸焰小狮",
    "lineage": "arcane_demon_spirit",
    "motif": "折纸狮精灵的杏橙鬃毛像一簇纸火焰，胸前挂小铜铃",
    "flavor": "它把害羞折在心里，把勇气抖成鬃毛。",
    "abilityName": "折出的勇气",
    "abilityText": "合奏：可移除此精灵的护盾；若成功移除，本回合此精灵攻击+4。",
    "subKind": "default"
  },
  "spirit-153": {
    "title": "烤栗节奏官",
    "lineage": "elemental_elf",
    "motif": "烤栗子精灵戴着敲击木盘，圆帽蒸出柔软暖气",
    "flavor": "每颗栗子都热乎乎的，像刚刚练熟的小节。",
    "abilityName": "一颗留给你",
    "abilityText": "攻击后：可弃1张手牌；若如此做，对一只敌方精灵造成2点伤害。",
    "subKind": "default"
  },
  "spirit-154": {
    "title": "日晷口琴师",
    "lineage": "instrument_spirit",
    "motif": "日晷小精灵的金色扇盘背后转出柔和日光，手捧木口琴",
    "flavor": "影子指到哪里，长音就延伸到哪里。",
    "abilityName": "正午长音",
    "abilityText": "回合开始：若己方玩家生命高于对手，给予此精灵1层护盾；否则本回合此精灵攻击+2。",
    "subKind": "strings"
  },
  "spirit-155": {
    "title": "火羽双拍鸟",
    "lineage": "elemental_elf",
    "motif": "双尾火羽鸟精灵一翅杏黄一翅浅橙，踏在两枚圆鼓上",
    "flavor": "双翅轮流拍打，天空也不会觉得拥挤。",
    "abilityName": "两拍相让",
    "abilityText": "登场：选择两只己方其他精灵；第一只永久攻击-1（最低0），第二只本回合攻击+3。",
    "subKind": "default"
  },
  "spirit-156": {
    "title": "赤陶回声罐",
    "lineage": "instrument_spirit",
    "motif": "赤陶罐精灵带着笑脸浅刻纹，罐口飘出温暖波纹",
    "flavor": "盖子打开，里面是一整天收集的小回响。",
    "abilityName": "罐里存着光",
    "abilityText": "离场：对全体敌方精灵各造成1点伤害；若本回合己方已攻击至少3次，改为各造成2点。",
    "subKind": "default"
  },
  "spirit-157": {
    "title": "晨跑小号队",
    "lineage": "instrument_spirit",
    "motif": "三枚拟人小号组成的精灵小队，戴杏色小帽排成弧线",
    "flavor": "它们走得整齐，却从不催促落后的脚步。",
    "abilityName": "齐步不抢拍",
    "abilityText": "合奏：使己方其他精灵中攻击最低的一只本回合攻击+4（并列时任选）。",
    "subKind": "default"
  },
  "spirit-158": {
    "title": "金穗调音师",
    "lineage": "celestial_fairy",
    "motif": "金穗胡须的温和调音师坐在小木台上，用铜拨片弹暖色吉他",
    "flavor": "自己轻一点，伙伴就能响一点。",
    "abilityName": "把热情分出去",
    "abilityText": "登场：使己方其他精灵永久攻击+1；此精灵每使一只精灵增加攻击，便永久攻击-1（最低0）。",
    "subKind": "default"
  },
  "spirit-159": {
    "title": "朝阳舞台兽",
    "lineage": "arcane_demon_spirit",
    "motif": "暖金色舞台兽背着弧形小幕布，耳侧是柔软聚光灯花",
    "flavor": "每次谢幕，都为明天留一个快乐的开场。",
    "abilityName": "谢幕前的约定",
    "abilityText": "回合结束：若己方本回合攻击至少3次，抽1张牌并给予己方全体精灵各1层护盾。",
    "subKind": "default"
  },
  "spirit-160": {
    "title": "焰羽晨钟王",
    "lineage": "instrument_spirit",
    "motif": "高大温和的金羽钟兽，钟形胸甲与羽翼都圆润柔软，背后是一轮杏金朝阳",
    "flavor": "清晨不靠催促醒来，靠一声愿意回应的钟鸣。",
    "abilityName": "唤醒整个清晨",
    "abilityText": "登场：使己方其他精灵本回合攻击+3。攻击后：若本次攻击使敌方精灵离场，抽2张牌；每回合最多触发1次。",
    "subKind": "bell"
  },
  "spirit-161": {
    "title": "月缝独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "雾蓝小独角兽，额角像弯曲银针，蹄边悬着半月形拨片，低头缝合一条星光缎带",
    "flavor": "它把缺了一角的月亮缝成一枚拨片。",
    "abilityName": "缝月针",
    "abilityText": "登场：查看牌库顶1张；若其节拍数为偶数，给予己方另一只精灵1层护盾；再将该牌放回牌库顶或底。",
    "subKind": "unicorn"
  },
  "spirit-162": {
    "title": "绒云飞马",
    "lineage": "unicorn_pegasus",
    "motif": "圆润白绒小飞马，四蹄短小，蓝羽双翼抱住一团云棉邮包，邮包露出发亮的空白谱纸",
    "flavor": "云朵邮包里装着还没唱出口的晚安。",
    "abilityName": "云棉邮包",
    "abilityText": "离场：可将1张手牌置于牌库底；若如此做，给予己方一只精灵1层护盾。",
    "subKind": "pegasus"
  },
  "spirit-163": {
    "title": "露星独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "浅蓝独角兽有透明露珠长角，短鬃如流动银线，正用额角折射三颗星形水滴",
    "flavor": "露珠经过额角，便会分出七种轻声。",
    "abilityName": "晨露棱镜",
    "abilityText": "登场：选择己方另一只攻击不超过2的精灵，给予它1层护盾并治疗1点。",
    "subKind": "unicorn"
  },
  "spirit-164": {
    "title": "纸月飞马",
    "lineage": "unicorn_pegasus",
    "motif": "薰衣草色小飞马，折纸般宽阔月白双翼，悬空前蹄轻敲折纸节拍器",
    "flavor": "翅膀每折一下，天空就翻过一小页。",
    "abilityName": "折月拍",
    "abilityText": "合奏：查看牌库顶2张，按任意顺序放回；此精灵本回合攻击+1。",
    "subKind": "pegasus"
  },
  "spirit-165": {
    "title": "夜铃独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "深靛圆脸独角兽，短螺旋角挂着三枚银铃，闭眼摇头数拍，尾巴像小流星",
    "flavor": "只有正好三声铃响，星河的门才开。",
    "abilityName": "三声报时",
    "abilityText": "回合结束：若你的手牌恰有3张，抽1张牌，并使此精灵永久攻击+1。",
    "subKind": "unicorn"
  },
  "spirit-166": {
    "title": "微眠飞马",
    "lineage": "unicorn_pegasus",
    "motif": "柔蓝飞马蜷起四蹄，巨大枕头形羽翼撑开作盾，身旁浮着一枚带银色月纹的小枕头",
    "flavor": "它不催人起床，只负责守住最后一小梦。",
    "abilityName": "枕边护送",
    "abilityText": "守护。登场：可将己方另一只精灵的护盾移给此精灵；若成功转移，治疗原目标2点。",
    "subKind": "pegasus"
  },
  "spirit-167": {
    "title": "镜湖独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "冰蓝独角兽有镜面额角，站在一小片悬浮湖面上，倒影化作圆润竖琴轮廓",
    "flavor": "它先听水面，再决定今天用哪种音色。",
    "abilityName": "倒影试音",
    "abilityText": "登场：若己方另一只精灵当前攻击与此精灵相同，抽1张牌；否则此精灵获得1层护盾。",
    "subKind": "unicorn"
  },
  "spirit-168": {
    "title": "星邮飞马",
    "lineage": "unicorn_pegasus",
    "motif": "宝蓝小飞马背着星形邮袋，双翼甩出银色信封，前蹄托着一枚竖琴形封蜡",
    "flavor": "每一封回信，都比流星慢半拍地到。",
    "abilityName": "星封回信",
    "abilityText": "攻击后：可明示1张手牌并放到牌库顶；若如此做，给予己方另一只精灵1层护盾。",
    "subKind": "pegasus"
  },
  "spirit-169": {
    "title": "钟摆瞌睡狐",
    "lineage": "instrument_spirit",
    "motif": "圆滚蓝狐，尾巴是垂着月牙的钟摆，抱着一只带星点的怀表，半眯眼打哈欠",
    "flavor": "尾巴摆到最左边，它才会睁开一只眼。",
    "abilityName": "慢一小拍",
    "abilityText": "登场：选择一只敌方精灵，使其休止；若它已有休止，改为将其当前攻击永久减1。",
    "subKind": "fox"
  },
  "spirit-170": {
    "title": "月蚕织谱师",
    "lineage": "night_spirit",
    "motif": "蓝紫色胖月蚕卷着银丝，四只短手织一片空白五线谱样布，头戴圆月软帽",
    "flavor": "破掉的谱页，也有自己的新和声。",
    "abilityName": "银丝补谱",
    "abilityText": "合奏：选择己方一只受伤精灵，治疗它2点；若因此恢复至生命上限，抽1张牌。",
    "subKind": "scroll"
  },
  "spirit-171": {
    "title": "星砂小天平",
    "lineage": "instrument_spirit",
    "motif": "有表情的星砂天平精灵，一侧盛着发亮沙粒，一侧放一枚小拨片，秤杆弯成微笑",
    "flavor": "它觉得半个休止符和一整颗星一样重。",
    "abilityName": "称一称音符",
    "abilityText": "登场：比较此时双方手牌数，只执行一项：你较少，抽1张；较多，此精灵永久攻击+1；相同则获得1层护盾。",
    "subKind": "default"
  },
  "spirit-172": {
    "title": "绒夜谱夹",
    "lineage": "instrument_spirit",
    "motif": "绒毛蝙蝠般的谱夹精灵，月白翅膀夹着一卷蓝色空白谱纸，两只圆耳闪着星光",
    "flavor": "它夹住的不是纸，是这一夜安稳的节拍。",
    "abilityName": "别让风翻页",
    "abilityText": "守护。回合结束：若此精灵有护盾，查看牌库顶1张，可将其置于牌库底。",
    "subKind": "scroll"
  },
  "spirit-173": {
    "title": "彗尾调音鼠",
    "lineage": "night_spirit",
    "motif": "小蓝鼠拖着薰衣草彗尾，双手拧一枚星形调音旋钮，圆耳上挂着银色弦线",
    "flavor": "它用彗星尾巴擦亮每一个有点暗的音。",
    "abilityName": "彗尾变调",
    "abilityText": "回声。登场：选择己方另一只精灵，本回合攻击+1；若其节拍数为奇数，再治疗它1点。",
    "subKind": "default"
  },
  "spirit-174": {
    "title": "望远镜小熊",
    "lineage": "night_spirit",
    "motif": "雾紫小熊抱着比身体大的短望远镜，镜头是一枚发光星星，脚下垫着两片月形饼干",
    "flavor": "望远镜对准的是明天第一声问候。",
    "abilityName": "抬头换个角",
    "abilityText": "登场：查看牌库顶3张，可保留其中1张放回牌库顶，其余置于牌库底；若未保留牌，抽1张牌。",
    "subKind": "default"
  },
  "spirit-175": {
    "title": "摇篮星环",
    "lineage": "night_spirit",
    "motif": "会笑的蓝紫星环精灵，环内悬着小摇篮，环外三只软星星戴着不同形状睡帽",
    "flavor": "它转过一圈，所有小梦就换一次座位。",
    "abilityName": "轮流守梦",
    "abilityText": "回合开始：可将己方一只精灵的护盾移给另一只己方精灵；若成功转移，两者各治疗1点。",
    "subKind": "default"
  },
  "spirit-176": {
    "title": "极光谱鲸",
    "lineage": "night_spirit",
    "motif": "圆润极光小鲸，身体是蓝紫渐层的平涂色块，鱼鳍像翻开的谱页，背上漂着弧形星河",
    "flavor": "它一次换气，就替天空翻过一张谱页。",
    "abilityName": "翻页极光",
    "abilityText": "攻击后：若被攻击的敌方精灵存活，查看牌库顶2张，将其中1张放回顶，另一张放到底。",
    "subKind": "whale"
  },
  "spirit-177": {
    "title": "星井钓梦者",
    "lineage": "night_spirit",
    "motif": "蓝色长耳梦灵蹲在小星井旁，钓竿末端挂着竖琴形光团，围巾绕出一圈星星",
    "flavor": "井里没有水，只有昨天还没唱完的星。",
    "abilityName": "钓上旧星",
    "abilityText": "登场：可将己方弃牌堆中1张节拍数不超过3的精灵牌置于牌库顶；若如此做，己方另一只精灵获得1层护盾。",
    "subKind": "default"
  },
  "spirit-178": {
    "title": "月幕大提琴",
    "lineage": "instrument_spirit",
    "motif": "有温柔圆脸的月幕大提琴精灵，蓝紫琴身披月白幕布，琴弓变成弯月，星尘环绕脚边",
    "flavor": "舞台暗下来时，低音还会陪你多走一段。",
    "abilityName": "幕后的低声",
    "abilityText": "守护。离场：查看牌库顶3张，将其中1张加入手牌，其余置于牌库底；若选中牌节拍数为偶数，治疗己方一只精灵2点。",
    "subKind": "strings"
  },
  "spirit-179": {
    "title": "银河玻璃龟",
    "lineage": "night_spirit",
    "motif": "透明蓝紫玻璃龟，圆壳里住着简化银河，四脚是绒云，抬头吹出一枚银色低音泡泡",
    "flavor": "它背着的银河，永远给最后一个音留位置。",
    "abilityName": "慢光护壳",
    "abilityText": "登场：己方全体精灵获得1层护盾。回合结束：若己方至少3只精灵有护盾，查看牌库顶2张并按任意顺序放回。",
    "subKind": "default"
  },
  "spirit-180": {
    "title": "北斗交响舟",
    "lineage": "instrument_spirit",
    "motif": "温柔有表情的星空小舟精灵，七颗星撑起帆，船头如圆润竖琴，蓝紫月白配色，四周漂着少量云朵",
    "flavor": "每个迷路的小节，都能在它的船上找到座位。",
    "abilityName": "七星归航",
    "abilityText": "登场：查看牌库顶5张，将其中至多2张节拍数不同的牌明示后加入手牌，其余置于牌库底。合奏：给予己方一只精灵护盾并治疗3点。",
    "subKind": "default"
  },
  "spirit-181": {
    "title": "纽扣独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "薄荷色圆润小独角兽，珊瑚色纽扣鬃毛，额角是圆头小缝针，前蹄举着一枚大纽扣",
    "flavor": "它把勇气扣好，才迈出今天第一小步。",
    "abilityName": "扣住好心情",
    "abilityText": "登场：可将己方另一只精灵的护盾移给此精灵；若成功转移，原目标本回合攻击+2。",
    "subKind": "unicorn"
  },
  "spirit-182": {
    "title": "汽水飞马",
    "lineage": "unicorn_pegasus",
    "motif": "珊瑚粉小飞马，透明汽水气泡尾巴，薄荷色短羽翼，蹄子踏着两颗大圆气泡",
    "flavor": "它的每次起飞，都带一点点咕噜声。",
    "abilityName": "咕噜起跳",
    "abilityText": "登场：若你的手牌不少于5张，此精灵获得1层护盾；否则本回合你下一张精灵牌费用减1，最低1。",
    "subKind": "pegasus"
  },
  "spirit-183": {
    "title": "拼布独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "薄荷和珊瑚两色拼布独角兽，短角覆着柔软绒布，鬃毛是几片不同几何纹理布条",
    "flavor": "不同的小布片，也能一起成为最舒服的披风。",
    "abilityName": "换片新花色",
    "abilityText": "合奏：可将1张手牌置于牌库底；若如此做，此精灵永久攻击+1并治疗1点。",
    "subKind": "unicorn"
  },
  "spirit-184": {
    "title": "风筝飞马",
    "lineage": "unicorn_pegasus",
    "motif": "奶油白小飞马，菱形风筝羽翼带珊瑚粉和薄荷色拼块，尾巴是三枚飘带蝴蝶结",
    "flavor": "有时退后一点，风反而会把你送得更远。",
    "abilityName": "牵住一阵风",
    "abilityText": "攻击后：若此精灵有护盾，可移除其护盾，将被攻击且仍在场的敌方精灵返回其拥有者手牌。",
    "subKind": "pegasus"
  },
  "spirit-185": {
    "title": "果冻独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "薄荷透明果冻独角兽，短圆角和珊瑚软糖鬃毛，四蹄压出浅浅弹性波纹",
    "flavor": "跑调落在它身上，也会弹回一声笑。",
    "abilityName": "软弹变奏",
    "abilityText": "登场：可令己方另一只精灵受到1点伤害；若如此做，此精灵永久+2生命上限并治疗2点。",
    "subKind": "unicorn"
  },
  "spirit-186": {
    "title": "彩带飞马",
    "lineage": "unicorn_pegasus",
    "motif": "珊瑚色小飞马，薄荷长彩带绕成双翼，正用前蹄解开一枚软绳结，表情认真",
    "flavor": "打了结的节奏，解开就又会飞了。",
    "abilityName": "把结解开",
    "abilityText": "登场：移除己方一只精灵的休止；若它原本有休止，本回合你下一张精灵牌费用减1，最低0。",
    "subKind": "pegasus"
  },
  "spirit-187": {
    "title": "软陶独角兽",
    "lineage": "unicorn_pegasus",
    "motif": "奶油白软陶独角兽，薄荷短角和珊瑚鬃毛，耳边压着明显手作圆印，双蹄捏一枚小音符",
    "flavor": "它总说：先捏出来，再慢慢调准。",
    "abilityName": "捏一个新音",
    "abilityText": "合奏：可将己方另一只精灵当前攻击永久变为2；若其攻击因此降低，给予它1层护盾。",
    "subKind": "unicorn"
  },
  "spirit-188": {
    "title": "糖纸飞马",
    "lineage": "unicorn_pegasus",
    "motif": "薄荷小飞马，珊瑚粉糖纸折翼，蹄边飘着三片几何亮纸片，鬃毛像卷曲包装缎带",
    "flavor": "它留下一阵轻响，像有人偷偷打开糖纸。",
    "abilityName": "亮片落雨",
    "abilityText": "离场：查看牌库顶2张，将其中节拍数较低的1张加入手牌，其余置于牌库底；节拍数相同则任选。",
    "subKind": "pegasus"
  },
  "spirit-189": {
    "title": "邮票小怪",
    "lineage": "arcane_demon_spirit",
    "motif": "有两只圆脚的珊瑚邮票小怪，齿孔边框像绒毛，头顶薄荷邮差帽，抱着一枚空白信封",
    "flavor": "它收的邮资，是一句刚学会的新旋律。",
    "abilityName": "寄往下一小节",
    "abilityText": "登场：可将己方另一只精灵返回手牌；若如此做，本回合它下次被打出时费用减2，最低1。",
    "subKind": "scroll"
  },
  "spirit-190": {
    "title": "倒影果酱罐",
    "lineage": "phantom_spirit",
    "motif": "圆润薄荷玻璃果酱罐精灵，珊瑚果酱里浮着倒立的小勺子，两只短手正把自己转过来",
    "flavor": "换个方向看，酸酸的部分也像新口味。",
    "abilityName": "上下颠一颠",
    "abilityText": "登场：选择己方另一只精灵；若它当前攻击高于当前生命，使其永久攻击-2并治疗2点；否则使其永久攻击+1。",
    "subKind": "default"
  },
  "spirit-191": {
    "title": "走调橡皮鸭",
    "lineage": "elemental_elf",
    "motif": "珊瑚橡皮小鸭，薄荷条纹小领结，背着夸张的小号，歪头吹出歪歪扭扭气泡",
    "flavor": "不小心的嘎声，也能成为副歌的开头。",
    "abilityName": "再来一遍嘎",
    "abilityText": "回合结束：若本回合你恰好打出1张精灵牌，可将1张手牌置于牌库底；若如此做，抽1张牌。",
    "subKind": "default"
  },
  "spirit-192": {
    "title": "跳格子魔毯",
    "lineage": "arcane_demon_spirit",
    "motif": "薄荷和珊瑚色跳格子魔毯精灵，流苏是四只小脚，中间有圆脸，边缘卷起像邀请朋友",
    "flavor": "它把休息的小方格，织在最热闹的地方。",
    "abilityName": "跳到下一格",
    "abilityText": "合奏：可将己方一只节拍数不超过2的精灵返回手牌；若如此做，抽1张牌并治疗此精灵2点。",
    "subKind": "default"
  },
  "spirit-193": {
    "title": "万用小匙",
    "lineage": "instrument_spirit",
    "motif": "会微笑的薄荷短柄小匙精灵，匙面托着珊瑚圆点，柄尾系着小蝴蝶结，短脚轻轻踮起",
    "flavor": "只舀走一点点，整碗节奏就变得刚刚好。",
    "abilityName": "舀走半拍",
    "abilityText": "回声。登场：选择一只敌方精灵，若其有护盾，移除护盾；否则使其本回合攻击-1。",
    "subKind": "default"
  },
  "spirit-194": {
    "title": "拼图企鹅",
    "lineage": "elemental_elf",
    "motif": "圆润珊瑚企鹅精灵，薄荷拼图形肚皮，鳍尖各托一块无图案拼图，脚下只留一小片白地",
    "flavor": "少一块的时候，它就把自己变成那一块。",
    "abilityName": "空位刚刚好",
    "abilityText": "登场：若己方场上恰有2只精灵，抽1张牌；若恰有4只，给予己方另一只精灵1层护盾。",
    "subKind": "default"
  },
  "spirit-195": {
    "title": "滚轴彩笔",
    "lineage": "instrument_spirit",
    "motif": "有眼睛的薄荷滚轴彩笔精灵，珊瑚笔轮转出两条细色带，短胳膊握着一枚星形笔帽",
    "flavor": "它喜欢两种不一样的声音挨着走。",
    "abilityName": "涂出新声部",
    "abilityText": "登场：选择己方至多两只攻击不同的其他精灵，使它们本回合攻击各+2；若只选择1只，再给予它1层护盾。",
    "subKind": "default"
  },
  "spirit-196": {
    "title": "回纹八爪帽",
    "lineage": "arcane_demon_spirit",
    "motif": "珊瑚色八爪软帽精灵，薄荷帽带，八只短触手戴着各式圆头小耳罩，笑眯眯倾听",
    "flavor": "它有八条帽檐，留一条给不同的意见。",
    "abilityName": "把耳朵借来",
    "abilityText": "攻击后：若此精灵攻击的是敌方精灵且对方存活，双方各抽1张牌；然后此精灵获得1层护盾。",
    "subKind": "default"
  },
  "spirit-197": {
    "title": "纸箱变奏师",
    "lineage": "arcane_demon_spirit",
    "motif": "薄荷纸箱精灵穿珊瑚拼纸披风，箱盖像小翅膀，箱中跳出几颗原创新形状乐器积木",
    "flavor": "每打开一面箱盖，就多一种出场方式。",
    "abilityName": "打开另一面",
    "abilityText": "登场：可弃1张手牌；若如此做，从己方弃牌堆选择另一张节拍数与弃牌相同的精灵牌返回手牌。",
    "subKind": "default"
  },
  "spirit-198": {
    "title": "万花镜蜗牛",
    "lineage": "elemental_elf",
    "motif": "珊瑚蜗牛精灵背着薄荷万花镜壳，壳内只有简洁几何花瓣，触角顶着两颗透明圆珠",
    "flavor": "慢慢转，普通的一面也会变成惊喜。",
    "abilityName": "慢慢转个面",
    "abilityText": "守护。合奏：选择己方另一只精灵，使其本回合攻击+3；若它有护盾，可移除该护盾并抽1张牌。",
    "subKind": "default"
  },
  "spirit-199": {
    "title": "云团杂耍鲸",
    "lineage": "arcane_demon_spirit",
    "motif": "薄荷胖鲸戴珊瑚色小圆帽，鳍上抛着三团形状不同的云球，尾巴卷成柔软音符",
    "flavor": "它可以接住三颗云，也愿意等你接好第一颗。",
    "abilityName": "三球换拍",
    "abilityText": "登场：你先选择，对手再选择；双方各可将至多3张手牌明示后置于己方牌库底，再各抽等量的牌。双方合计每比6张少放1张，此精灵本回合攻击+1。",
    "subKind": "whale"
  },
  "spirit-200": {
    "title": "奇想折叠城",
    "lineage": "arcane_demon_spirit",
    "motif": "有温暖圆脸的折叠城精灵，薄荷与珊瑚几何纸屋围成身体，四只纸脚，头顶一枚大圆太阳，少量纸片环绕",
    "flavor": "小小一折，就给朋友们多留一间排练室。",
    "abilityName": "把世界翻开",
    "abilityText": "登场：可将己方至多两只其他精灵返回手牌；本回合这些牌下次打出时各减费2，最低0。每返回1只，此精灵获得永久攻击+1。",
    "subKind": "default"
  }
} as const
