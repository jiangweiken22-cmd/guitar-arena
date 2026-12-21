import { useTranslation } from 'react-i18next'
import i18n from '../i18n'

// Fixed admin copy only. Learner names, item names and unknown API details stay verbatim.
export const adminRewardsEnglish: Record<string, string> = {
  '操作失败，请稍后再试。': 'The operation failed. Please try again later.',
  '已批准': 'Approved', '已发放': 'Fulfilled', '已取消': 'Cancelled',
  '兑换「{{item}}」{{status}}。': 'Redemption “{{item}}” is now {{status}}.',
  '批准': 'Approve', '取消': 'Cancel', '发放': 'Fulfill', '退款': 'Refund',
  '打卡': 'Check-in', '连续里程碑': 'Streak milestone', '宝箱': 'Chest', '商城购买': 'Shop purchases',
  '礼品兑换': 'Gift redemption', '兑换退款': 'Redemption refund', '补偿积分': 'Compensation points',
  '技能升级': 'Skill upgrade', '老师评级': 'Teacher rating', '奖励': 'Bonus',
  '奖励和积分': 'Rewards and points',
  '好的努力': 'Nice work', '值得被奖励': 'You deserve a reward',
  '管理学员的奖励兑换、礼品发放与积分补偿，让每一份鼓励都被认真对待。': 'Manage learner redemptions, gift fulfillment and point compensation so every bit of encouragement is handled with care.',
  '奖励摘要': 'Reward summary', '兑换申请': 'Redemption requests', '查看和处理学员的礼品兑换申请': 'Review and process learner gift redemption requests',
  '礼品发放': 'Gift fulfillment', '已批准、待发放的礼品': 'Approved gifts waiting to be fulfilled',
  '积分补偿': 'Point compensation', '该学员累计补偿积分': 'Compensation points for this learner', '全部学员累计补偿积分': 'Compensation points for all learners',
  '当前筛选：': 'Current filter: ', '换一个': 'Choose another', '搜索用户': 'Search users', '输入账号或昵称筛选学员（默认显示全部）': 'Filter learners by username or display name (all shown by default)',
  '没有匹配的用户。': 'No matching users.', '正在读取': 'Loading', '全部学员': 'all learners', '奖励数据…': ' reward data…',
  '兑换记录（礼品发放走 待审批 → 已批准 → 已发放）': 'Redemptions (gifts move from Awaiting approval → Approved → Fulfilled)',
  '兑换记录': 'Redemption records', '时间': 'Time', '学员': 'Learner', '礼品': 'Gift', '积分': 'Points', '状态': 'Status', '操作': 'Actions',
  '兑换「{{item}}」已{{status}}。': 'Redemption “{{item}}” is now {{status}}.', '没有兑换记录。': 'No redemption records.',
  '积分流水': 'Point ledger', '类型': 'Type', '积分变动': 'Point change', '引用': 'Reference', '没有积分流水。': 'No point ledger entries.',
  '宝箱记录': 'Chest records', '日期': 'Date', '开启时间': 'Opened', '没有宝箱记录。': 'No chest records.',
  '道具': 'Item', '花费积分': 'Points spent', '没有购买记录。': 'No purchase records.',
  '库存': 'Inventory', '库存按学员查看：在上方搜索并选择一名学员后展示。': 'Inventory is shown per learner. Search for and select a learner above.', '库存是空的。': 'Inventory is empty.',
  '补偿学员': 'Learner to compensate', '补偿金额（正整数）': 'Compensation amount (positive integer)', '补偿金额': 'Compensation amount',
  '补偿事由（必填，随流水与审计留痕）': 'Reason (required; saved in the ledger and audit log)', '补偿事由': 'Compensation reason',
  '补偿记录将自动保存至审计日志，便于后续追溯和核查。': 'Compensation is saved to the audit log for later review.',
  '补偿按学员进行：在左侧搜索并选择一名学员（左侧列表会同步按该学员筛选），再为他补偿或调整积分。': 'Compensation is per learner. Search for and select a learner on the left, then add or adjust points.',
  '补偿积分应为不小于 1 的整数': 'Compensation points must be a whole number of at least 1', '补偿事由必填': 'A compensation reason is required',
  '已补偿 {{username}} {{amount}} 积分（当前共 {{points}} 分）。': 'Compensated {{username}} with {{amount}} points ({{points}} points total).',
  '退款:{{item}}': 'Refund: {{item}}', '将把这 {{points}} 积分退回给 {{username}}，兑换状态变为「已退款」。退款写积分流水与审计日志。': 'This returns {{points}} points to {{username}} and changes the redemption to “Refunded”. The refund is recorded in the point ledger and audit log.',
  '确认退款': 'Confirm refund', '已退款 {{points}} 积分（当前共 {{total}} 分）。': 'Refunded {{points}} points ({{total}} points total).',
}

export const adminRewardsChinese = Object.fromEntries(Object.keys(adminRewardsEnglish).map((key) => [key, key]))

export function adminRewardsText(key: string, values?: Record<string, string | number>): string {
  return String(i18n.t(key, { ...values, ns: 'adminRewards', keySeparator: false, nsSeparator: false, defaultValue: key }))
}

export function useAdminRewardsText() {
  useTranslation('adminRewards')
  return adminRewardsText
}
