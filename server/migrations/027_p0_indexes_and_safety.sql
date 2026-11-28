-- P0 索引补齐、幂等回执过期清理与防刷计数持久化

-- 1. 高频热路径缺失索引
CREATE INDEX IF NOT EXISTS stall_sales_seller_time ON stall_sales (seller_id, created_at);
CREATE INDEX IF NOT EXISTS sect_contest_entries_player ON sect_contest_entries (player_id, week_id);
CREATE INDEX IF NOT EXISTS player_items_item_id ON player_items (item_id);
CREATE INDEX IF NOT EXISTS ingot_ledger_created ON ingot_ledger (created_at);
CREATE INDEX IF NOT EXISTS gacha_log_created ON gacha_log (created_at);
CREATE INDEX IF NOT EXISTS sessions_account ON sessions (account_id);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS admin_sessions_admin ON admin_sessions (admin_id);
CREATE INDEX IF NOT EXISTS admin_sessions_expires ON admin_sessions (expires_at);
CREATE INDEX IF NOT EXISTS players_bounty_active
  ON players (((profile->>'bountyUntil')::bigint), id)
  WHERE (profile->>'bountyUntil') IS NOT NULL;
CREATE INDEX IF NOT EXISTS players_created_at ON players (created_at DESC, id);
CREATE INDEX IF NOT EXISTS accounts_banned_until ON accounts (banned_until) WHERE banned_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS shop_purchases_goods ON shop_purchases (goods_id);
CREATE INDEX IF NOT EXISTS announcements_active ON announcements (starts_at DESC, ends_at) WHERE NOT revoked;

-- 2. 幂等回执表增加创建时间，支持定期清理防止无限膨胀
ALTER TABLE player_actions ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS player_actions_created ON player_actions (created_at);

-- 3. 后台关键写操作（发邮件、调资产等）幂等回执表
CREATE TABLE IF NOT EXISTS admin_actions (
  admin_id uuid NOT NULL REFERENCES admin_accounts(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (admin_id, request_id)
);
CREATE INDEX IF NOT EXISTS admin_actions_created ON admin_actions (created_at);

-- 4. 副本每日领奖上限、华山/门派演武每日挑战上限与同对手冷却持久化
CREATE TABLE IF NOT EXISTS player_activity_limits (
  player_id uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  scope text NOT NULL,
  day integer NOT NULL,
  count integer NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (player_id, scope, day)
);
CREATE INDEX IF NOT EXISTS player_activity_limits_day ON player_activity_limits (day);

CREATE TABLE IF NOT EXISTS player_match_cooldowns (
  player_id uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  scope text NOT NULL,
  target_id uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  last_at bigint NOT NULL,
  PRIMARY KEY (player_id, scope, target_id)
);
CREATE INDEX IF NOT EXISTS player_match_cooldowns_last ON player_match_cooldowns (last_at);
