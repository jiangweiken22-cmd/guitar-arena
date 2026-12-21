/**
 * 练吉他服务端数据库(规格 13 章):SQLite + WAL,使用 Node 内置 node:sqlite,零原生依赖。
 * 所有表按规格 13 章定义;另加 auth_sessions(登录会话,规格未定义但 Cookie 认证必需)。
 */

import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions(
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);

-- P1 多角色模型(规格 4.1):user_roles 是权限判断的唯一事实源;
-- users.role 仅作向后兼容镜像(写入用户时同步最高优先级角色 admin>teacher>learner)。
CREATE TABLE IF NOT EXISTS user_roles(
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  PRIMARY KEY(user_id, role)
);

CREATE TABLE IF NOT EXISTS learner_profiles(
  user_id TEXT PRIMARY KEY,
  daily_goal_minutes INTEGER NOT NULL,
  weekly_sessions INTEGER NOT NULL DEFAULT 5,
  timezone TEXT NOT NULL,
  onboarding_completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS teacher_students(
  teacher_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  status TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  revoked_at TEXT,
  PRIMARY KEY(teacher_id, student_id)
);

CREATE TABLE IF NOT EXISTS teacher_student_messages(
  id TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  sender_user_id TEXT NOT NULL,
  sender_role TEXT NOT NULL,
  content TEXT NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tsm_student_created ON teacher_student_messages(student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tsm_teacher_unread ON teacher_student_messages(teacher_id, read_at, created_at DESC);

CREATE TABLE IF NOT EXISTS learner_adventure_state(
  user_id TEXT PRIMARY KEY,
  step INTEGER NOT NULL DEFAULT 0,
  claimed_milestones_json TEXT NOT NULL DEFAULT '[]',
  active_stage_id TEXT NOT NULL DEFAULT 'bedroom',
  unlocked_avatars_json TEXT NOT NULL DEFAULT '["panda"]',
  parent_pin_hash TEXT,
  updated_at TEXT NOT NULL
);

-- 学员社交：只允许同一老师下的 learner 互相看到动态与互动。
-- poke 每天每个方向一条；together 记录双方实际完成的练习秒数，双方都完成后才发加成。
CREATE TABLE IF NOT EXISTS social_pokes(
  sender_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  date TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(sender_id, recipient_id, date)
);
CREATE INDEX IF NOT EXISTS idx_social_pokes_recipient ON social_pokes(recipient_id, date);

CREATE TABLE IF NOT EXISTS social_together_sessions(
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  date TEXT NOT NULL,
  status TEXT NOT NULL,
  owner_seconds INTEGER NOT NULL DEFAULT 0,
  peer_seconds INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE(owner_id, peer_id, date)
);
CREATE INDEX IF NOT EXISTS idx_social_together_peer ON social_together_sessions(peer_id, date);

CREATE TABLE IF NOT EXISTS chest_entitlements(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  status TEXT NOT NULL,
  reward_json TEXT,
  created_at TEXT NOT NULL,
  opened_at TEXT,
  UNIQUE(user_id, date)
);

CREATE TABLE IF NOT EXISTS redemptions(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  points INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS family_gifts(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  points INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_family_gifts_user ON family_gifts(user_id, created_at);

CREATE TABLE IF NOT EXISTS family_redemptions(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  gift_id TEXT NOT NULL,
  gift_name TEXT NOT NULL,
  points INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending', 'fulfilled', 'cancelled')),
  created_at TEXT NOT NULL,
  fulfilled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_family_redemptions_user ON family_redemptions(user_id, created_at);

CREATE TABLE IF NOT EXISTS characters(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  world_id TEXT NOT NULL,
  character_type TEXT NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  scene_spec_json TEXT,
  approved_asset_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS world_profiles(
  id TEXT PRIMARY KEY,
  user_id TEXT UNIQUE NOT NULL,
  world_id TEXT NOT NULL,
  generation_version TEXT NOT NULL,
  identity_seed TEXT NOT NULL,
  profile_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS generated_assets(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  world_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  variant TEXT NOT NULL,
  status TEXT NOT NULL,
  task_id TEXT,
  asset_path TEXT,
  fallback_path TEXT,
  prompt_hash TEXT NOT NULL,
  generation_version TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, world_id, kind, variant, prompt_hash, generation_version)
);

CREATE TABLE IF NOT EXISTS scores(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  score_key TEXT NOT NULL,
  source_path TEXT NOT NULL,
  draft_json TEXT,
  version INTEGER NOT NULL,
  is_current INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scores_user ON scores(user_id);

CREATE TABLE IF NOT EXISTS practice_sessions(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  score_id TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  seconds INTEGER NOT NULL,
  source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_practice_sessions_user ON practice_sessions(user_id);

-- Original completion identity is separate from local-day accounting segments.
CREATE TABLE IF NOT EXISTS practice_completions(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  seconds INTEGER NOT NULL,
  source TEXT NOT NULL,
  practice_timezone TEXT NOT NULL,
  card_timezone TEXT NOT NULL,
  card_date TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, started_at, completed_at)
);
CREATE INDEX IF NOT EXISTS idx_practice_completions_user_date ON practice_completions(user_id, card_date);
CREATE INDEX IF NOT EXISTS idx_practice_completions_user_created ON practice_completions(user_id, created_at, id);
CREATE TABLE IF NOT EXISTS practice_completion_refs(
  user_id TEXT NOT NULL,
  client_ref TEXT NOT NULL,
  completion_id TEXT NOT NULL,
  PRIMARY KEY(user_id, client_ref)
);

CREATE TABLE IF NOT EXISTS checkins(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  source TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, date)
);
CREATE TABLE IF NOT EXISTS checkin_practice_completions(
  user_id TEXT NOT NULL,
  checkin_id TEXT NOT NULL,
  completion_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id, completion_id)
);
CREATE INDEX IF NOT EXISTS idx_checkin_practice_completions_checkin
  ON checkin_practice_completions(user_id, checkin_id);

CREATE TABLE IF NOT EXISTS point_ledger(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  reference_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, type, reference_id)
);

CREATE TABLE IF NOT EXISTS inventory(
  user_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  PRIMARY KEY(user_id, item_id)
);

CREATE TABLE IF NOT EXISTS stage_placements(
  user_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  generated_asset_id TEXT NOT NULL,
  slot TEXT NOT NULL,
  z_index INTEGER NOT NULL,
  scale REAL NOT NULL,
  offset_x REAL NOT NULL,
  offset_y REAL NOT NULL,
  PRIMARY KEY(user_id, slot)
);

-- 统一角色外观模型(2026-10-03 新计划 §一):皮肤/边框/徽章,每槽最多一件;
-- 皮肤绑定角色版本(切角色禁止沿用旧角色皮肤),边框/徽章为透明独立叠加层。
CREATE TABLE IF NOT EXISTS stage_appearance(
  user_id TEXT NOT NULL,
  slot TEXT NOT NULL CHECK(slot IN ('skin', 'border', 'badge')),
  item_id TEXT NOT NULL,
  character_id TEXT,
  character_version TEXT,
  asset_id TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, slot)
);

-- P2 角色库(计划 §3 UserCharacter):六默认角色 + 用户自定义角色,按 user_id 隔离。
-- source: 'default'(计划 §2 六默认角色,固定存在不可删) | 'custom'(用户自建,角色数量由资源与权限策略控制)。
-- role 镜像当前舞台定位:'protagonist' | 'companion';候选区角色记 'companion'(出场状态以 character_rosters 为准)。
-- prompt_status: 自定义角色提示词状态机 draft → confirmed → queued(计划 §4:未确认不得触发 Kimi 生成);
--   默认角色提示词由计划 §18 固定,种子时直接记 'confirmed'。
-- status: 'fallback'(先用占位/旧素材展示) | 'generating' | 'ready' | 'failed',绝不伪造生成成功。
CREATE TABLE IF NOT EXISTS user_characters(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source TEXT NOT NULL,
  template_id TEXT,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  personality TEXT NOT NULL,
  species_or_type TEXT NOT NULL,
  clothing TEXT NOT NULL,
  color_palette_json TEXT NOT NULL DEFAULT '[]',
  favorite_elements_json TEXT NOT NULL DEFAULT '[]',
  custom_prompt TEXT,
  prompt_status TEXT NOT NULL DEFAULT 'draft',
  asset_version TEXT NOT NULL,
  status TEXT NOT NULL,
  idle_asset_id TEXT,
  guitar_asset_id TEXT,
  reaction_asset_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_characters_user ON user_characters(user_id);

-- P2 角色花名册(计划 §3 CharacterRoster):主角 1 + 舞台配角最多 5(合计 max_active_characters=6);
-- 候选区角色不消失:自定义角色上台/删除后,默认角色始终在候选区可被再次选中。
CREATE TABLE IF NOT EXISTS character_rosters(
  user_id TEXT PRIMARY KEY,
  active_protagonist_id TEXT,
  active_companion_ids_json TEXT NOT NULL DEFAULT '[]',
  candidate_character_ids_json TEXT NOT NULL DEFAULT '[]',
  custom_character_ids_json TEXT NOT NULL DEFAULT '[]',
  max_custom_characters INTEGER DEFAULT NULL,
  max_active_characters INTEGER NOT NULL DEFAULT 6,
  updated_at TEXT NOT NULL
);

-- P2 角色快照(计划 §3 内容快照):换主角/海报/漫画/宝箱等历史内容冻结当时的角色版本,
-- 换主角或重新生成后历史内容不重渲染成新角色;snapshot 行只增不改。
CREATE TABLE IF NOT EXISTS character_snapshots(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  character_version TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  asset_url TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_character_snapshots_user ON character_snapshots(user_id);

CREATE TABLE IF NOT EXISTS assignments(
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  teacher_id TEXT NOT NULL,
  score_id TEXT,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_assignments_student ON assignments(student_id);

CREATE TABLE IF NOT EXISTS ratings(
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  teacher_id TEXT NOT NULL,
  technique_id TEXT NOT NULL,
  tier TEXT NOT NULL,
  note TEXT,
  rated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ratings_student ON ratings(student_id);

CREATE TABLE IF NOT EXISTS sync_mutations(
  client_mutation_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id, client_mutation_id)
);

CREATE TABLE IF NOT EXISTS audit_logs(
  id TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_user_id TEXT,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_user_id);

CREATE TABLE IF NOT EXISTS video_reviews(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  score_id TEXT,
  title TEXT NOT NULL,
  file_path TEXT,
  status TEXT NOT NULL,
  ai_comment TEXT,
  ai_review_json TEXT,
  teacher_comment TEXT,
  teacher_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_video_reviews_user ON video_reviews(user_id);

CREATE TABLE IF NOT EXISTS reference_videos(
  id TEXT PRIMARY KEY,
  teacher_id TEXT,
  technique_id TEXT NOT NULL,
  title TEXT NOT NULL,
  file_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reference_videos_technique ON reference_videos(technique_id);

-- P7 Kimi 调用审计(计划 3.1):provider/model/modelVersion/promptHash/inputHash/token usage/失败原因/成本估算。
-- Key 绝不落库;prompt/input 只存 sha256 哈希。
CREATE TABLE IF NOT EXISTS kimi_calls(
  id TEXT PRIMARY KEY,
  user_id TEXT,
  asset_id TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  model_version TEXT,
  prompt_hash TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  cost_estimate REAL,
  status TEXT NOT NULL,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kimi_calls_user ON kimi_calls(user_id);

-- P4 视频档案(规格 §5.1):一份档案、一次任务、一份主报告。
-- UNIQUE(user_id, client_upload_id):同一账号重复选择同一文件默认打开已有档案,不产生第二份。
CREATE TABLE IF NOT EXISTS videos(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  client_upload_id TEXT NOT NULL,
  title TEXT NOT NULL,
  score_id TEXT,
  content_hash TEXT,
  media_id TEXT,
  latest_review_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, client_upload_id)
);
CREATE INDEX IF NOT EXISTS idx_videos_user ON videos(user_id);

-- P4 媒体记录(规格 §5.4):文件由媒体记录统一管理,不按每条点评独立删共享路径。
-- sha256 可空:旧接口迁移进来的行没有哈希;state:available/expired。
CREATE TABLE IF NOT EXISTS media_files(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT,
  mime_type TEXT NOT NULL,
  state TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  expires_at TEXT,
  cleaned_at TEXT,
  clean_reason TEXT,
  clean_error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_files_user ON media_files(user_id);

-- P4 持久点评任务(规格 §5.3):切页/刷新/关浏览器后可恢复;重复提交返回已有任务。
-- status:queued → running → succeeded/failed/outcome-unknown;queued → cancelled。
-- idempotency_key UNIQUE:同键重放返回同一任务。
CREATE TABLE IF NOT EXISTS video_review_jobs(
  id TEXT PRIMARY KEY,
  video_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  review_version INTEGER NOT NULL,
  score_id TEXT,
  model TEXT,
  prompt_hash TEXT,
  input_hash TEXT,
  config_revision INTEGER,
  status TEXT NOT NULL,
  error_code TEXT,
  error_message TEXT,
  result_review_id TEXT,
  idempotency_key TEXT UNIQUE,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_video_review_jobs_video ON video_review_jobs(video_id);

-- P5 重复记录关联(规格 §5.2):人工确认建立、可撤销;绝不物理删除原记录与文件。
-- ref 统一身份:'video:<档案id>' 或 'review:<旧点评行id>'。
CREATE TABLE IF NOT EXISTS video_duplicate_links(
  id TEXT PRIMARY KEY,
  primary_ref TEXT NOT NULL,
  duplicate_ref TEXT NOT NULL,
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_video_dup_links_primary ON video_duplicate_links(primary_ref);

-- P7 生成额度(计划 P7 生成额度):单行配置(id=1),管理员可在后台调整。
CREATE TABLE IF NOT EXISTS generation_limits(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  daily_max_tasks INTEGER NOT NULL,
  monthly_token_budget INTEGER NOT NULL,
  per_task_max_tokens INTEGER NOT NULL,
  concurrency INTEGER NOT NULL,
  max_retries INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- P6 技能树(计划 P6 技能升级):技能证据行即升级凭据
-- (曲谱 ID / 证据类型 / Kimi 模型版本 / 老师 ID / 确认时间都在行上)。
-- evidence_type: 'kimi-video'(练后视频分析) | 'teacher'(老师确认) | 'self-practice'(相关练习记录)。
-- stage 仅区分 kimi-video 的两阶段:'suggestion'(视频分析流程写入的建议)
-- 与 'confirmed'(用户确认);self-practice/teacher 行 stage 为 NULL。
-- 确认行沿用建议行的 model_version;teacher_id 仅老师证据有值。
CREATE TABLE IF NOT EXISTS skill_evidence(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  technique_id TEXT NOT NULL,
  score_id TEXT,
  evidence_type TEXT NOT NULL,
  stage TEXT,
  model_version TEXT,
  teacher_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_skill_evidence_user_technique ON skill_evidence(user_id, technique_id);

-- 指板知识课只记录完整答题轮次；不写演奏技能证据、评级、积分或打卡。
CREATE TABLE IF NOT EXISTS knowledge_lesson_attempts(
  user_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  answered INTEGER NOT NULL CHECK(answered = 10),
  correct INTEGER NOT NULL CHECK(correct >= 0 AND correct <= answered),
  duration_ms INTEGER NOT NULL CHECK(duration_ms >= 0 AND duration_ms <= 86400000),
  completed_at TEXT NOT NULL,
  result_json TEXT NOT NULL,
  PRIMARY KEY(user_id, attempt_id)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_lesson_attempts_user_lesson ON knowledge_lesson_attempts(user_id, lesson_id);

-- P14 海报:新记录为 MiniMax 生成的装饰位图；历史 SVG 记录继续只读兼容。
-- 用户照片由前端叠加合成,不入库;本表只存生成结果与元数据。
-- status: 'generated'(位图已校验并落盘) | 'failed'(供应商不可用/输出无效,error_message 已脱敏)。
CREATE TABLE IF NOT EXISTS posters(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  theme TEXT NOT NULL,
  title TEXT NOT NULL,
  comment TEXT NOT NULL,
  special_request TEXT,
  status TEXT NOT NULL,
  asset_path TEXT,
  mime_type TEXT,
  width INTEGER,
  height INTEGER,
  prompt_hash TEXT NOT NULL,
  model_version TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posters_user ON posters(user_id);

-- P14 双卡片海报:视觉卡为 MiniMax 位图；文字卡为结构化数据，旧 SVG 路径继续只读。
CREATE TABLE IF NOT EXISTS poster_bundles(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  character_version TEXT NOT NULL,
  character_snapshot_json TEXT NOT NULL,
  text_card_json TEXT NOT NULL,
  theme TEXT NOT NULL,
  visual_asset_path TEXT,
  visual_mime_type TEXT,
  visual_width INTEGER,
  visual_height INTEGER,
  title TEXT,
  status TEXT NOT NULL,
  prompt_hash TEXT NOT NULL,
  model_version TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_poster_bundles_user ON poster_bundles(user_id);

-- P10 练习周期归档(规格 P10「归档旧周期 → 创建新练习周期」,替代「清空进度」):
-- 当前周期的打卡/练习/积分/宝箱打包成 JSON 快照存一行,归档后清空当期;
-- 归档后 30 天内(restore_deadline)可恢复,超期拒绝(410)。
CREATE TABLE IF NOT EXISTS practice_cycles(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  cycle_no INTEGER NOT NULL,
  status TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  range_start TEXT,
  range_end TEXT,
  archived_at TEXT NOT NULL,
  archived_by TEXT,
  restore_deadline TEXT NOT NULL,
  restored_at TEXT,
  restored_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_practice_cycles_user ON practice_cycles(user_id);

-- P10 备份历史:manual=后台手动备份;pre-restore=恢复前自动安全快照;restore-point=恢复点记录。
CREATE TABLE IF NOT EXISTS admin_backups(
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  actor_user_id TEXT
);

-- P10 管理员配置(AES-256-GCM 密文 KV,如 Kimi Key;绝不存明文,见 admin-config.mjs)。
CREATE TABLE IF NOT EXISTS admin_config(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- P3 配置中心:非密钥已发布值(JSON 编码)、全局版本号、非密钥变更历史。
-- 密钥字段仍只存 admin_config 密文;历史表绝不写密钥字段(见 config-center.mjs)。
CREATE TABLE IF NOT EXISTS app_config_values(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS app_config_meta(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS app_config_history(
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  key TEXT NOT NULL,
  value TEXT,
  changed_by TEXT,
  changed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_config_history_rev ON app_config_history(revision);

-- P5b 内容栏目(规格 §3.3 内容):公共示例曲谱/海报主题/道具礼品目录/技能说明的统一注册表。
-- 状态机:draft(草稿) → published(发布) → disabled(停用) → published;archived(归档)为终态前可回 disabled。
-- 被历史练习/交易引用的条目只能归档,不物理删除;历史交易快照(积分流水/兑换行)不随目录修改改写。
CREATE TABLE IF NOT EXISTS content_items(
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft',
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(type, key)
);
CREATE INDEX IF NOT EXISTS idx_content_items_type ON content_items(type, status);
`

/** 既有库增补的可空列(CREATE TABLE IF NOT EXISTS 不会改旧表,只能 ALTER TABLE 增量迁移)。 */
const ADD_COLUMN_MIGRATIONS = {
  point_ledger: {
    reason: 'TEXT',
  },
  learner_profiles: {
    weekly_sessions: 'INTEGER NOT NULL DEFAULT 5',
  },
  family_gifts: {
    archived_at: 'TEXT',
  },
  generated_assets: {
    character_id: 'TEXT',
    equipment_id: 'TEXT',
    equipment_snapshot_json: 'TEXT',
    provider: 'TEXT',
    model_version: 'TEXT',
    input_hash: 'TEXT',
    mime_type: 'TEXT',
    width: 'INTEGER',
    height: 'INTEGER',
    format: 'TEXT',
    started_at: 'TEXT',
    finished_at: 'TEXT',
  },
  practice_sessions: {
    timezone: 'TEXT',
    created_at: 'TEXT',
    completion_id: 'TEXT',
  },
  practice_completions: {
    contract_version: 'INTEGER NOT NULL DEFAULT 1',
    reward_timezone: 'TEXT',
    reward_date: 'TEXT',
    activity_version: 'INTEGER',
    activity_status: "TEXT NOT NULL DEFAULT 'unavailable'",
    activity_segments_json: "TEXT NOT NULL DEFAULT '[]'",
    activity_hash: 'TEXT',
  },
  checkins: {
    practice_completion_ref: 'TEXT',
  },
  scores: {
    source_kind: 'TEXT',
    page_count: 'INTEGER',
  },
  auth_sessions: {
    /* P4c 敏感操作 5 分钟重认证(规格 §4.5 第 4 条):最近一次密码复验时间 */
    reauthenticated_at: 'TEXT',
  },
  video_reviews: {
    /* 完整结构化 AI 评语(JSON:summary/strengths/improvements);ai_comment 只存摘要,保留兼容 */
    ai_review_json: 'TEXT',
    /* P1 媒体状态精确化:not-uploaded/uploading/available/upload-failed/expired/missing/unknown。
       旧行为 NULL → 列表按 unknown 展示,绝不虚构"已超 7 天清理"。 */
    media_state: 'TEXT',
    media_uploaded_at: 'TEXT',
    media_cleaned_at: 'TEXT',
    media_clean_reason: 'TEXT',
    media_clean_error: 'TEXT',
    /* P1 通知去重:学员打开点评详情后标记,轮询/刷新不再重复提示 */
    learner_read_at: 'TEXT',
    /* P4 视频档案关联(规格 §5.1):点评挂在视频档案下,review_version 为档案内版本号 */
    video_id: 'TEXT',
    review_version: 'INTEGER',
    /* P5 管理端隐藏错误点评(规格 §3.3 视频与点评):学员端不可见,服务端保留原文 */
    hidden_at: 'TEXT',
    hidden_by: 'TEXT',
  },
  redemptions: {
    /* P5b 历史交易快照(规格 §3.3 内容):兑换时冻结礼品名,目录改名不改写历史 */
    item_name: 'TEXT',
  },
  assignments: {
    /* 任务结构化(对齐「教师任务管理」原型):可空标题与技巧树标注(62 项目录,
       见 skills-catalog.mjs SKILL_TREE);旧行保持 NULL,读出视图回退 text。 */
    title: 'TEXT',
    technique_id: 'TEXT',
  },
  posters: {
    /* MiniMax 图片真实输出元数据;旧海报(SVG)保持 NULL,不能按扩展名猜格式。 */
    mime_type: 'TEXT',
    width: 'INTEGER',
    height: 'INTEGER',
  },
  poster_bundles: {
    visual_mime_type: 'TEXT',
    visual_width: 'INTEGER',
    visual_height: 'INTEGER',
    /* 双卡标题由服务端随快照保存；旧记录为空时客户端回退本机登记簿/默认标题。 */
    title: 'TEXT',
  },
  user_characters: {
    /* 角色素材审批状态机(计划A §6 / 计划B §11):生成成功先写 pending_*(不直接生效),
       用户确认后 pending → approved;展示素材只读 approved_*,未确认的新图
       绝不进入首页/海报/漫画/展示台/对话。 */
    approved_asset_id: 'TEXT',
    approved_version: 'TEXT',
    pending_asset_id: 'TEXT',
    pending_version: 'TEXT',
  },
}

/** 用 PRAGMA table_info 守卫,只补缺失列;重复执行安全。 */
function addMissingColumns(db) {
  for (const [table, columns] of Object.entries(ADD_COLUMN_MIGRATIONS)) {
    const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name))
    for (const [name, type] of Object.entries(columns)) {
      if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`)
    }
  }
}

/** 旧单角色库回填:users.role 映射进 user_roles(admin→admin, teacher→teacher, student→learner)。 */
function backfillUserRoles(db) {
  db.exec(`INSERT OR IGNORE INTO user_roles(user_id, role)
    SELECT id, CASE role WHEN 'admin' THEN 'admin' WHEN 'teacher' THEN 'teacher' ELSE 'learner' END FROM users`)
}

/**
 * sync_mutations 键空间迁移:旧表 client_mutation_id 全局主键 → 新表 (user_id, client_mutation_id) 复合主键。
 * 幂等键本来就是「每用户」命名空间(客户端 checkin:<date>/purchase:<item>:<date> 等固定键不含用户标识);
 * 旧全局键空间下同设备/同库第二个用户用同键会 409 冲突(2026-09-18 回归实测:购买上云被吞、素材任务未建)。
 * 检测 user_id 不在主键里即重建搬数据;重复执行安全(PRAGMA 守卫)。
 */
function migrateSyncMutationsKeyScope(db) {
  const info = db.prepare('PRAGMA table_info(sync_mutations)').all()
  if (info.length === 0) return // 表还没建(全新库走 SCHEMA 直接建)
  const userPk = info.find((column) => column.name === 'user_id')?.pk ?? 0
  if (userPk > 0) return // 已是复合主键
  db.exec(`CREATE TABLE sync_mutations__per_user(
      client_mutation_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(user_id, client_mutation_id)
    );
    INSERT OR IGNORE INTO sync_mutations__per_user(client_mutation_id, user_id, result_json, created_at)
      SELECT client_mutation_id, user_id, result_json, created_at FROM sync_mutations;
    DROP TABLE sync_mutations;
    ALTER TABLE sync_mutations__per_user RENAME TO sync_mutations;`)
}

/**
 * character_rosters 迁移:旧表 max_custom_characters 为 NOT NULL DEFAULT 6(每用户最多 6 个自定义角色),
 * 新契约改为 NULL=不设上限(角色库无限保存,上限由服务端资源与权限策略控制)。
 * SQLite 不能 ALTER 掉 NOT NULL,只能重建表搬数据;PRAGMA 守卫,重复执行安全。
 */
function migrateCharacterRostersMaxCustom(db) {
  const info = db.prepare('PRAGMA table_info(character_rosters)').all()
  if (info.length === 0) return // 表还没建(全新库走 SCHEMA 直接建)
  const column = info.find((item) => item.name === 'max_custom_characters')
  if (!column || column.notnull === 0) return // 已可空(或列缺失交给 SCHEMA/后续迁移)
  db.exec(`CREATE TABLE character_rosters__unlimited_custom(
      user_id TEXT PRIMARY KEY,
      active_protagonist_id TEXT,
      active_companion_ids_json TEXT NOT NULL DEFAULT '[]',
      candidate_character_ids_json TEXT NOT NULL DEFAULT '[]',
      custom_character_ids_json TEXT NOT NULL DEFAULT '[]',
      max_custom_characters INTEGER DEFAULT NULL,
      max_active_characters INTEGER NOT NULL DEFAULT 6,
      updated_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO character_rosters__unlimited_custom(
      user_id, active_protagonist_id, active_companion_ids_json, candidate_character_ids_json,
      custom_character_ids_json, max_custom_characters, max_active_characters, updated_at
    )
      SELECT user_id, active_protagonist_id, active_companion_ids_json, candidate_character_ids_json,
        custom_character_ids_json, NULL, max_active_characters, updated_at FROM character_rosters;
    DROP TABLE character_rosters;
    ALTER TABLE character_rosters__unlimited_custom RENAME TO character_rosters;`)
}

function migrateFamilyRedemptionsCancelled(db) {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'family_redemptions'").get()?.sql ?? ''
  if (!sql || sql.includes("'cancelled'")) return
  db.exec(`CREATE TABLE family_redemptions__cancelled(
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, gift_id TEXT NOT NULL,
      gift_name TEXT NOT NULL, points INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'fulfilled', 'cancelled')),
      created_at TEXT NOT NULL, fulfilled_at TEXT
    );
    INSERT INTO family_redemptions__cancelled(id, user_id, gift_id, gift_name, points, status, created_at, fulfilled_at)
      SELECT id, user_id, gift_id, gift_name, points, status, created_at, fulfilled_at FROM family_redemptions;
    DROP TABLE family_redemptions;
    ALTER TABLE family_redemptions__cancelled RENAME TO family_redemptions;
    CREATE INDEX IF NOT EXISTS idx_family_redemptions_user ON family_redemptions(user_id, created_at);`)
}

function migratePublicReferenceVideos(db) {
  if (!db.prepare('PRAGMA table_info(reference_videos)').all().find((column) => column.name === 'teacher_id')?.notnull) return
  db.exec(`CREATE TABLE reference_videos__public(
      id TEXT PRIMARY KEY, teacher_id TEXT, technique_id TEXT NOT NULL, title TEXT NOT NULL,
      file_path TEXT NOT NULL, created_at TEXT NOT NULL
    );
    INSERT INTO reference_videos__public(id, teacher_id, technique_id, title, file_path, created_at)
      SELECT id, teacher_id, technique_id, title, file_path, created_at FROM reference_videos;
    DROP TABLE reference_videos;
    ALTER TABLE reference_videos__public RENAME TO reference_videos;
    CREATE INDEX IF NOT EXISTS idx_reference_videos_technique ON reference_videos(technique_id);`)
}

/** 打开(必要时创建)数据库并保证表结构存在;对旧库做增量迁移。`:memory:` 可用于测试。 */
export function openDatabase(path = process.env.TINGXIAN_DB ?? 'tingxian.db') {
  const db = new DatabaseSync(path)
  try {
    /* 多个本地进程偶尔会同时启动。先等待现有写事务，而不是立即报 database is locked；
       再用 IMMEDIATE 锁把 PRAGMA→ALTER 的旧库迁移串行化，避免 duplicate column 竞态。 */
    db.exec('PRAGMA busy_timeout = 10000')
    /* 新库进入 WAL 后该模式会持久化。首个并发连接尚未切换成功时，另一连接可能
       正占有锁；busy_timeout 不覆盖 journal_mode PRAGMA，因此锁冲突时交给持锁者完成。 */
    try { db.exec('PRAGMA journal_mode = WAL') } catch (error) {
      if (error?.errcode !== 5) throw error
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(SCHEMA)
      addMissingColumns(db)
      backfillUserRoles(db)
      migrateSyncMutationsKeyScope(db)
      migrateCharacterRostersMaxCustom(db)
      migrateFamilyRedemptionsCancelled(db)
      migratePublicReferenceVideos(db)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function nowIso() {
  return new Date().toISOString()
}
