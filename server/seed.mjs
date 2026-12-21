/**
 * P1 种子账号(规格 4.1 默认角色):ken=learner+admin, laoshi=teacher, test=learner, admin=admin。
 * 幂等:按 username 判断是否已存在,已存在则整个跳过——不覆盖用户已改密码、不改已有角色。
 * 生产启动不创建账号或改数据;开发/测试才播种。生产验收按发布决策保留独立 admin/admin 账号。
 * 由 server.mjs 启动时调用;openDatabase 本身不种子(测试与备份恢复场景需要空库)。
 */

import crypto from 'node:crypto'
import { hashPassword } from './auth.mjs'
import { ensureDefaultCharacters } from './characters.mjs'
import { nowIso } from './db.mjs'
import { mirrorRoleOf } from './http.mjs'

const DEFAULT_DAILY_GOAL_MINUTES = 30
const DEFAULT_TIMEZONE = 'Asia/Shanghai'

const SEED_USERS = [
  {
    username: 'ken',
    password: '123456',
    displayName: 'Ken（演示）',
    roles: ['learner', 'admin'],
    learnerProfile: { onboardingCompleted: true },
  },
  {
    username: 'laoshi',
    password: 'laoshi',
    displayName: '老师',
    roles: ['teacher'],
    learnerProfile: null,
  },
  {
    username: 'test',
    password: 'test',
    displayName: '测试学员',
    roles: ['learner'],
    learnerProfile: { onboardingCompleted: false },
  },
  {
    username: 'admin',
    password: 'admin',
    displayName: '系统管理员',
    roles: ['admin'],
    learnerProfile: null,
  },
]

const SEED_TEACHER_STUDENTS = [
  { teacher: 'laoshi', student: 'ken' },
  { teacher: 'laoshi', student: 'test' },
]

/** 生产不写库;开发环境中若不存在则创建种子账号与师生关系。 */
export function seedAccounts(db, { env = process.env } = {}) {
  if (env.NODE_ENV === 'production') {
    return
  }
  const now = nowIso()
  db.exec('BEGIN')
  try {
    const ids = {}
    for (const seed of SEED_USERS) {
      const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(seed.username)
      if (existing) {
        ids[seed.username] = existing.id
        continue
      }
      const id = crypto.randomUUID()
      ids[seed.username] = id
      db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, seed.username, hashPassword(seed.password), seed.displayName, mirrorRoleOf(seed.roles), 'active', now, now)
      for (const role of seed.roles) {
        db.prepare('INSERT OR IGNORE INTO user_roles(user_id, role) VALUES(?, ?)').run(id, role)
      }
      if (seed.learnerProfile) {
        db.prepare('INSERT INTO learner_profiles(user_id, daily_goal_minutes, timezone, onboarding_completed_at, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?)')
          .run(id, DEFAULT_DAILY_GOAL_MINUTES, DEFAULT_TIMEZONE, seed.learnerProfile.onboardingCompleted ? now : null, now, now)
      }
      /* P2(计划 §2):test 账号种子六默认角色,默认主角胖哒、其余五只进候选区;
         ken/laoshi 不种——ken 由 GET /api/v1/characters 懒种子建 legacy 花名册(女王+四伙伴+六默认候选);
         已存在账号(上面 continue 跳过)与新注册账号由 GET /api/v1/characters 懒种子兜底,口径一致。 */
      if (seed.username === 'test') {
        ensureDefaultCharacters(db, { id, username: seed.username })
      }
    }
    for (const pair of SEED_TEACHER_STUDENTS) {
      if (!ids[pair.teacher] || !ids[pair.student]) continue
      db.prepare("INSERT OR IGNORE INTO teacher_students(teacher_id, student_id, status, assigned_at, revoked_at) VALUES(?, ?, 'active', ?, NULL)")
        .run(ids[pair.teacher], ids[pair.student], now)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
