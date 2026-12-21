import { useTranslation } from 'react-i18next'
import i18n from '../i18n'

// Fixed collection and chest-pool UI only; content names and unknown API errors stay verbatim.
export const adminCollectionEnglish: Record<string, string> = {
  '普通': 'Common', '稀有': 'Rare', '特别': 'Special', '传奇': 'Legendary',
  '角色': 'Character', '表情': 'Reaction', '装备': 'Equipment', '舞台道具': 'Stage prop', '技能': 'Skill', '知识': 'Knowledge',
  '卡牌目录': 'Card catalog', '管理卡牌类型、奖池权重与重复补偿，保存即发布新版本。': 'Manage card types, pool weights and duplicate compensation. Saving publishes a new version.',
  '正在读取卡牌目录…': 'Loading the card catalog…', '目录版本': 'Catalog version',
  '配置版本 {{revision}}': 'Configuration version {{revision}}', ' · 最近修改 {{date}}': ' · Last updated {{date}}',
  ' · 还没有后台修改(当前为代码默认)': ' · No admin changes yet (using code defaults)',
  '保存中…': 'Saving…', '保存目录': 'Save catalog', '取消': 'Cancel', '刷新目录': 'Refresh catalog', '编辑目录': 'Edit catalog',
  '稀有度默认重复补偿（积分）': 'Default duplicate compensation by rarity (points)',
  '{{rarity}}重复补偿': '{{rarity}} duplicate compensation',
  '单卡可在下表单独覆盖;没有覆盖的卡按稀有度默认值补偿。': 'Override individual cards below. Other cards use the default compensation for their rarity.',
  '卡牌目录列表': 'Card catalog list', '卡牌': 'Card', '类型': 'Type', '稀有度': 'Rarity', '奖池权重': 'Pool weight',
  '重复补偿（积分）': 'Duplicate compensation (points)', '状态': 'Status', '启用': 'Enable', '启用中': 'Enabled', '已停用': 'Disabled', '停用': 'Disable',
  '{{title}}奖池权重': '{{title}} pool weight', '{{title}}重复补偿': '{{title}} duplicate compensation', '{{title}}启用状态': '{{title}} enabled state',
  '停用的卡牌不会进入宝箱抽卡;权重只在启用卡牌间生效,同稀有度档按权重抽取。': 'Disabled cards are excluded from chests. Weights apply among enabled cards of the same rarity.',
  '稀有度 {{rarity}} 的重复补偿应为非负整数': 'Duplicate compensation for {{rarity}} must be a non-negative integer',
  '卡牌「{{title}}」的奖池权重需为 1-10000 的整数': 'The pool weight for “{{title}}” must be an integer from 1 to 10000',
  '卡牌「{{title}}」的重复补偿应为非负整数': 'Duplicate compensation for “{{title}}” must be a non-negative integer',
  '卡牌目录已保存,配置版本 {{revision}}。新开启的宝箱立即使用新目录;已发出的卡牌不受影响。': 'Card catalog saved, configuration version {{revision}}. Newly opened chests use it immediately; previously issued cards are unaffected.',
  '卡牌目录刚被其他人修改,请刷新后再改(你的编辑内容已保留,点「刷新目录」会读取最新版本)。': 'Someone else just changed the card catalog. Refresh before editing again. Your draft is retained; “Refresh catalog” loads the latest version.',
  '已读取最新卡牌目录。': 'Loaded the latest card catalog.',
  '宝箱奖池': 'Chest prize pool', '查看奖池概率，调整彩蛋掉率与稀有度权重。': 'Review prize probabilities and adjust egg drop rates and rarity weights.',
  '正在读取宝箱奖池…': 'Loading the chest prize pool…', '奖池版本': 'Prize pool version', '保存奖池': 'Save prize pool', '刷新奖池': 'Refresh prize pool', '编辑奖池': 'Edit prize pool',
  '积分档位（只读）': 'Point tiers (read-only)', '积分档位列表': 'Point tier list', '档位': 'Tier', '积分范围': 'Point range', '权重': 'Weight', '概率': 'Probability',
  '积分档位的档位与权重在「配置」栏目的 rewards.chestPool 里编辑,这里只读展示当前生效概率。': 'Edit point tiers and weights under rewards.chestPool in Configuration. This page shows their current probabilities as read-only.',
  '道具档位': 'Item tiers', '道具档位列表': 'Item tier list', '道具来源': 'Item source', '道具重复补偿（积分）': 'Duplicate item compensation (points)',
  '档位与权重同在「配置」栏目编辑;学员已拥有抽到的道具时,按上面的补偿折积分。': 'Edit tiers and weights in Configuration. An item the learner already owns is converted to the compensation points above.',
  '稀有度权重（合计必须为 100）;当前概率:普通 {{common}} · 稀有 {{rare}} · 特别 {{special}}': 'Rarity weights (must total 100). Current probabilities: Common {{common}} · Rare {{rare}} · Special {{special}}',
  '普通卡权重': 'Common card weight', '稀有卡权重': 'Rare card weight', '特别卡权重': 'Special card weight',
  '宝箱卡池共 {{total}} 张（启用 {{enabled}} 张）;单卡启用/权重/重复补偿在「卡牌目录」栏目编辑。': 'The chest pool has {{total}} cards ({{enabled}} enabled). Edit individual card availability, weight and duplicate compensation in Card catalog.',
  '彩蛋': 'Eggs', '彩蛋独立掉率（每次定奖额外摇一次,与主奖互不影响）;当前概率 {{probability}};彩蛋池:{{names}}': 'Eggs have a separate extra draw for each reward, independent of the main prize. Current probability: {{probability}}. Egg pool: {{names}}',
  '彩蛋掉率（0-100）': 'Egg drop rate (0–100)', '彩蛋重复补偿（积分）': 'Duplicate egg compensation (points)',
  '学员集齐彩蛋池后再中彩蛋,按补偿折积分。': 'After a learner collects all eggs, further egg drops are converted to compensation points.',
  '重复处理规则': 'Duplicate rules',
  '道具重复折 {{item}} 积分 · 彩蛋重复折 {{egg}} 积分 · 卡牌重复按稀有度补偿:{{cards}}(在「卡牌目录」编辑)': 'Duplicate items: {{item}} points · Duplicate eggs: {{egg}} points · Duplicate cards by rarity: {{cards}} (edit in Card catalog)',
  '每日上限': 'Daily limit',
  '每位学员每天最多 {{count}} 个每日宝箱。这是数据库约束({{source}})写死的硬性规则,后台不可配置;要变更只能改服务端代码并重新部署。': 'Each learner can receive at most {{count}} daily chest per day. This is a fixed database constraint ({{source}}), unavailable in admin configuration. Changing it requires a server code change and redeployment.',
  '彩蛋掉率需为 0-100 的整数': 'The egg drop rate must be an integer from 0 to 100',
  '彩蛋重复补偿应为非负整数': 'Duplicate egg compensation must be a non-negative integer',
  '道具重复补偿应为非负整数': 'Duplicate item compensation must be a non-negative integer',
  '卡牌{{rarity}}档权重需为 0-100 的整数': 'The {{rarity}} card weight must be an integer from 0 to 100',
  '卡牌稀有度权重 普通+稀有+特别 必须合计 100': 'Common + Rare + Special card rarity weights must total 100',
  '宝箱奖池已保存,配置版本 {{revision}}。之后开出的宝箱立即使用新奖池;已获得的奖励不受影响。': 'Chest prize pool saved, configuration version {{revision}}. Newly opened chests use it immediately; previously received rewards are unaffected.',
  '宝箱奖池刚被其他人修改,请刷新后再改(你的编辑内容已保留,点「刷新奖池」会读取最新版本)。': 'Someone else just changed the chest prize pool. Refresh before editing again. Your draft is retained; “Refresh prize pool” loads the latest version.',
  '已读取最新宝箱奖池。': 'Loaded the latest chest prize pool.',
}

const namespace = 'adminCollection'
i18n.addResourceBundle('zh', namespace, Object.fromEntries(Object.keys(adminCollectionEnglish).map((key) => [key, key])))
i18n.addResourceBundle('en', namespace, adminCollectionEnglish)

type MessageValues = Record<string, string | number | { key: string }>
export type AdminCollectionMessage = string | { key: string; values?: MessageValues }
export function adminCollectionMessage(key: string, values?: MessageValues): AdminCollectionMessage { return { key, values } }
export function adminCollectionText(key: string, values?: Record<string, string | number>): string {
  return String(i18n.t(key, { ...values, ns: namespace, keySeparator: false, nsSeparator: false, defaultValue: key }))
}
export function useAdminCollectionText() { useTranslation(namespace); return adminCollectionText }
export function renderAdminCollectionMessage(value: AdminCollectionMessage): string {
  if (typeof value === 'string') return value
  const values = Object.fromEntries(Object.entries(value.values ?? {}).map(([key, part]) => [key, typeof part === 'object' ? adminCollectionText(part.key) : part]))
  return adminCollectionText(value.key, values)
}
