-- 2026-12 产品决策（K70）：客户内部身份（会籍）体系与检索性能优化。
-- 与画像 tags 词表彻底隔离（AI 打标绝不触碰内部身份），支持在期/历史状态、族群大类聚合与自动规则同步。

-- 1. 内部身份定义词表（admin 维护，软删；code / name 各自 live-unique，code 创建后不可改）
CREATE TABLE identity_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  group_code TEXT NOT NULL,
  group_name TEXT NOT NULL,
  tier INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  deleted_at INTEGER
);

CREATE UNIQUE INDEX identity_types_code_live_uq ON identity_types(code) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX identity_types_name_live_uq ON identity_types(name) WHERE deleted_at IS NULL;
CREATE INDEX identity_types_group_idx ON identity_types(group_code);

-- 预置私董族群四档身份（2025 小私董 / 2026 女商私董 / 创始私董 / 年度幕僚）
INSERT INTO identity_types (code, name, group_code, group_name, tier, enabled, created_at, updated_at) VALUES
  ('sd_mini',    '小私董',   'sidong', '私董', 1, 1, unixepoch() * 1000, unixepoch() * 1000),
  ('sd_member',  '女商私董', 'sidong', '私董', 2, 1, unixepoch() * 1000, unixepoch() * 1000),
  ('sd_founder', '创始私董', 'sidong', '私董', 3, 1, unixepoch() * 1000, unixepoch() * 1000),
  ('sd_advisor', '年度幕僚', 'sidong', '私董', 4, 1, unixepoch() * 1000, unixepoch() * 1000);

-- 2. 自动归属规则：产品成交 / 交付类型 → 内部身份
-- include_gift=1 表示 paid 与 gift 均触发；refunded/closed/软删不触发。
-- validity_mode: fixed(固定周期，如 2026-08-01~2027-07-31) | delivery(跟随交付单) | rolling(按月顺延) | permanent(长期)
CREATE TABLE identity_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_type_id INTEGER NOT NULL REFERENCES identity_types(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('product', 'delivery_type')),
  target_id INTEGER NOT NULL,
  include_gift INTEGER NOT NULL DEFAULT 1 CHECK (include_gift IN (0, 1)),
  validity_mode TEXT NOT NULL DEFAULT 'fixed' CHECK (validity_mode IN ('fixed', 'delivery', 'rolling', 'permanent')),
  starts_at INTEGER,
  ends_at INTEGER,
  duration_months INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (identity_type_id, target_type, target_id)
);

CREATE INDEX identity_rules_target_idx ON identity_rules(target_type, target_id);
CREATE INDEX identity_rules_type_idx ON identity_rules(identity_type_id);

-- 3. 客户内部身份物化表（每客户每身份一行汇总，写时同步、读时走索引）
CREATE TABLE customer_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  identity_type_id INTEGER NOT NULL REFERENCES identity_types(id) ON DELETE CASCADE,
  starts_at INTEGER,
  ends_at INTEGER,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('auto', 'manual')),
  manual_status TEXT CHECK (manual_status IN ('active', 'expired')),
  evidence_json TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (customer_id, identity_type_id)
);

CREATE INDEX customer_identities_type_ends_idx ON customer_identities(identity_type_id, ends_at, customer_id);
CREATE INDEX customer_identities_customer_idx ON customer_identities(customer_id, ends_at);

-- 4. 实时只读视图（给 Agent SQL 直查，零多表 JOIN，口径与 REST 100% 一致）
CREATE VIEW v_customer_identities AS
SELECT
  ci.id,
  ci.customer_id,
  ci.identity_type_id,
  it.code AS identity_code,
  it.name AS identity_name,
  it.group_code,
  it.group_name,
  it.tier,
  ci.starts_at,
  ci.ends_at,
  ci.source,
  ci.manual_status,
  CASE
    WHEN ci.manual_status IS NOT NULL THEN ci.manual_status
    WHEN ci.ends_at IS NULL OR ci.ends_at >= (unixepoch() * 1000) THEN 'active'
    ELSE 'expired'
  END AS status,
  ci.evidence_json,
  ci.note,
  ci.updated_at
FROM customer_identities ci
INNER JOIN identity_types it ON it.id = ci.identity_type_id AND it.deleted_at IS NULL
INNER JOIN customers c ON c.id = ci.customer_id AND c.deleted_at IS NULL;

-- 5. 补齐高频客户/成交查询局部索引（消除列表排序与反查全表扫描）
CREATE INDEX customers_live_updated_idx ON customers(updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX deals_live_customer_stage_idx ON deals(customer_id, stage) WHERE deleted_at IS NULL;
CREATE INDEX deals_live_product_stage_idx ON deals(product_id, stage) WHERE deleted_at IS NULL;
