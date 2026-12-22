-- Schema inicial da stack de traqueamento.
-- Um banco D1 por projeto (recomendado). As tabelas também carregam project_slug
-- para permitir reaproveitar o mesmo banco em mais de um funil, se necessário.

CREATE TABLE IF NOT EXISTS sessions (
  click_id TEXT PRIMARY KEY,
  project_slug TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  fbp TEXT,
  fbc TEXT,
  fbclid TEXT,
  gclid TEXT,
  msclkid TEXT,
  ga_client_id TEXT,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_content TEXT,
  utm_term TEXT,
  landing_url TEXT,
  referrer TEXT,
  ip TEXT,
  user_agent TEXT,
  country TEXT,
  region TEXT,
  city TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_project_created ON sessions(project_slug, created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_visitor ON sessions(visitor_id);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_slug TEXT NOT NULL,
  event_name TEXT NOT NULL,
  event_id TEXT NOT NULL,
  click_id TEXT,
  source TEXT NOT NULL CHECK (source IN ('browser', 'server', 'webhook')),
  value REAL,
  currency TEXT,
  fbp_source TEXT,
  fbc_source TEXT,
  pixel_blocked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(project_slug, event_name, event_id)
);
CREATE INDEX IF NOT EXISTS idx_events_project_created ON events(project_slug, created_at);
CREATE INDEX IF NOT EXISTS idx_events_name_created ON events(event_name, created_at);

CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_slug TEXT NOT NULL,
  click_id TEXT,
  name TEXT,
  email TEXT,
  phone TEXT,
  origin TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_leads_project_created ON leads(project_slug, created_at);

CREATE TABLE IF NOT EXISTS orders (
  order_id TEXT PRIMARY KEY, -- formato: plataforma:id (ex.: kiwify:abc123)
  platform TEXT NOT NULL DEFAULT 'kiwify',
  is_order_bump INTEGER NOT NULL DEFAULT 0,
  project_slug TEXT NOT NULL,
  click_id TEXT,
  product_id TEXT,
  product_name TEXT,
  total_value REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'BRL',
  status TEXT NOT NULL CHECK (status IN ('paid', 'refunded', 'chargeback', 'waiting_payment', 'refused', 'review')),
  customer_name TEXT,
  customer_email TEXT,
  customer_phone TEXT,
  matched_click INTEGER NOT NULL DEFAULT 0,
  raw_event_type TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  approved_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_orders_project_status_created ON orders(project_slug, status, created_at);

-- Outbox de entrega para a Meta. Guarda SOMENTE o payload já com hash,
-- nunca e-mail/telefone puros e nunca o token.
CREATE TABLE IF NOT EXISTS meta_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_slug TEXT NOT NULL,
  event_name TEXT NOT NULL,
  event_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  meta_response TEXT,
  next_retry_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT,
  UNIQUE(project_slug, event_name, event_id)
);
CREATE INDEX IF NOT EXISTS idx_deliveries_status_retry ON meta_deliveries(status, next_retry_at);

CREATE TABLE IF NOT EXISTS ad_spend_daily (
  date TEXT NOT NULL,
  project_slug TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  campaign_name TEXT,
  spend REAL NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (date, project_slug, campaign_id)
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key_hash TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0
);

-- Itens da compra (principal, bump, upsell quando a plataforma informa).
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  product_id TEXT,
  product_name TEXT,
  value REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'BRL',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

-- Histórico da sincronização de gasto da Meta, para o dashboard mostrar
-- quando foi a última atualização e se ela falhou.
CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_slug TEXT NOT NULL,
  platform TEXT NOT NULL,
  status TEXT NOT NULL,
  rows_synced INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
