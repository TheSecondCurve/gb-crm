-- 2026-12 产品决策（K71）：客户权益台账（按次录入 / 核销 / 撤销 / 存量转化 / 全操作留痕）。
-- 解耦 deals.delivery_date IS NULL，独立记账并保留全部操作记录供追溯；核销时自动回填关联成交 delivery_date。

-- 1. 客户权益余额表（按次计量，软删）
CREATE TABLE customer_entitlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  total_count INTEGER NOT NULL DEFAULT 1 CHECK (total_count > 0),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= total_count),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('deal', 'manual')),
  deal_id INTEGER REFERENCES deals(id) ON DELETE SET NULL,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  delivery_type_id INTEGER REFERENCES delivery_types(id) ON DELETE SET NULL,
  expires_at INTEGER,
  voided_at INTEGER,
  void_reason TEXT,
  delivery_date_synced INTEGER NOT NULL DEFAULT 0 CHECK (delivery_date_synced IN (0, 1)),
  delivery_date_synced_value INTEGER,
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  deleted_at INTEGER
);

CREATE INDEX customer_entitlements_customer_idx ON customer_entitlements(customer_id, deleted_at);
CREATE INDEX customer_entitlements_deal_idx ON customer_entitlements(deal_id);
CREATE INDEX customer_entitlements_delivery_type_idx ON customer_entitlements(delivery_type_id);
CREATE INDEX customer_entitlements_expires_idx ON customer_entitlements(expires_at);

-- 2. 核销流水表（永不删除；撤销仅置 revoked_at/revoked_by/revoke_reason，余额自动退回）
CREATE TABLE entitlement_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entitlement_id INTEGER NOT NULL REFERENCES customer_entitlements(id),
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  redeemed_at INTEGER NOT NULL,
  delivery_id INTEGER REFERENCES deliveries(id) ON DELETE SET NULL,
  note TEXT,
  revoked_at INTEGER,
  revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  revoke_reason TEXT,
  created_at INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX entitlement_redemptions_entitlement_idx ON entitlement_redemptions(entitlement_id);
CREATE INDEX entitlement_redemptions_delivery_idx ON entitlement_redemptions(delivery_id);

-- 3. 权益操作记录表（append-only，无软删；完整保留录入/调整/核销/撤销/作废/删除全部历史）
CREATE TABLE entitlement_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entitlement_id INTEGER NOT NULL REFERENCES customer_entitlements(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  entitlement_title TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('create', 'update', 'redeem', 'revoke', 'void', 'delete')),
  data_json TEXT,
  created_at INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX entitlement_events_entitlement_idx ON entitlement_events(entitlement_id, created_at DESC);
CREATE INDEX entitlement_events_customer_idx ON entitlement_events(customer_id, created_at DESC);
CREATE INDEX entitlement_events_type_idx ON entitlement_events(event_type, created_at DESC);

-- 4. 只读视图：实时推导剩余次数与状态（voided > expired > exhausted > active），供 Agent SQL 直查
CREATE VIEW v_customer_entitlements AS
SELECT
  ce.id,
  ce.customer_id,
  c.nickname AS customer_nickname,
  ce.title,
  ce.total_count,
  ce.used_count,
  MAX(0, ce.total_count - ce.used_count) AS remaining_count,
  CASE
    WHEN ce.voided_at IS NOT NULL THEN 'voided'
    WHEN ce.expires_at IS NOT NULL AND ce.expires_at < (unixepoch() * 1000) THEN 'expired'
    WHEN ce.used_count >= ce.total_count THEN 'exhausted'
    ELSE 'active'
  END AS status,
  ce.source,
  ce.deal_id,
  ce.product_id,
  ce.delivery_type_id,
  ce.expires_at,
  ce.voided_at,
  ce.void_reason,
  ce.note,
  ce.created_at,
  ce.updated_at,
  ce.created_by
FROM customer_entitlements ce
INNER JOIN customers c ON c.id = ce.customer_id AND c.deleted_at IS NULL
WHERE ce.deleted_at IS NULL;
