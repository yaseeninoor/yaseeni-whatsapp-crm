-- Multi-business CRM foundation.
-- Safe additive migration: does not alter or delete existing Yaseeni CRM tables or records.
CREATE TABLE IF NOT EXISTS businesses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  phone_number TEXT,
  whatsapp_phone_number_id TEXT UNIQUE,
  whatsapp_business_account_id TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO businesses (id, name, slug, phone_number, is_active)
VALUES
  ('yaseeni', 'Yaseeni', 'yaseeni', NULL, 1),
  ('awniyya', 'Awniyya Travels', 'awniyya-travels', '+919360752255', 1);

CREATE TABLE IF NOT EXISTS business_members (
  business_id TEXT NOT NULL,
  admin_username TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'agent',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (business_id, admin_username),
  FOREIGN KEY (business_id) REFERENCES businesses(id),
  FOREIGN KEY (admin_username) REFERENCES admins(username)
);

CREATE TABLE IF NOT EXISTS business_ai_settings (
  business_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  system_prompt TEXT NOT NULL DEFAULT '',
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (business_id) REFERENCES businesses(id)
);

CREATE TABLE IF NOT EXISTS business_ai_knowledge (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (business_id) REFERENCES businesses(id)
);
CREATE INDEX IF NOT EXISTS idx_business_ai_knowledge_business
  ON business_ai_knowledge(business_id, created_at);

CREATE TABLE IF NOT EXISTS business_contacts (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  wa_id TEXT,
  phone TEXT,
  name TEXT,
  email TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, wa_id),
  FOREIGN KEY (business_id) REFERENCES businesses(id)
);
CREATE INDEX IF NOT EXISTS idx_business_contacts_business
  ON business_contacts(business_id, updated_at);

CREATE TABLE IF NOT EXISTS business_conversations (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  unread_count INTEGER NOT NULL DEFAULT 0,
  assigned_to TEXT,
  last_message_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (business_id) REFERENCES businesses(id),
  FOREIGN KEY (contact_id) REFERENCES business_contacts(id)
);
CREATE INDEX IF NOT EXISTS idx_business_conversations_business
  ON business_conversations(business_id, last_message_at);

CREATE TABLE IF NOT EXISTS business_messages (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  wa_message_id TEXT,
  direction TEXT NOT NULL,
  message_type TEXT NOT NULL DEFAULT 'text',
  body TEXT,
  status TEXT NOT NULL DEFAULT 'received',
  raw_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, wa_message_id),
  FOREIGN KEY (business_id) REFERENCES businesses(id),
  FOREIGN KEY (conversation_id) REFERENCES business_conversations(id)
);
CREATE INDEX IF NOT EXISTS idx_business_messages_conversation
  ON business_messages(business_id, conversation_id, created_at);

CREATE TABLE IF NOT EXISTS awniyya_travel_enquiries (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL DEFAULT 'awniyya',
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  service_type TEXT NOT NULL,
  pickup_location TEXT,
  drop_location TEXT,
  travel_date TEXT,
  passengers INTEGER,
  vehicle_type TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (business_id) REFERENCES businesses(id)
);
CREATE INDEX IF NOT EXISTS idx_awniyya_enquiries_status
  ON awniyya_travel_enquiries(status, created_at);
