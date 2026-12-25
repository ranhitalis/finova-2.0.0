PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'RUB', balance_minor INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS transactions (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), type TEXT NOT NULL, amount_minor INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'RUB', description TEXT NOT NULL, idempotency_key TEXT, status TEXT NOT NULL DEFAULT 'posted', source_type TEXT NOT NULL DEFAULT 'manual', external_id TEXT, instrument_id TEXT, trade_date TEXT, import_batch_id TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS deposits (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), account_id TEXT NOT NULL REFERENCES accounts(id), name TEXT NOT NULL, principal_minor INTEGER NOT NULL, annual_rate_bps INTEGER NOT NULL, term_months INTEGER NOT NULL, opened_at TEXT NOT NULL, maturity_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active');
CREATE TABLE IF NOT EXISTS positions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), ticker TEXT NOT NULL, asset_type TEXT NOT NULL, quantity REAL NOT NULL, average_price_minor INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'RUB');
CREATE TABLE IF NOT EXISTS quotes (ticker TEXT PRIMARY KEY, price_minor INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'RUB', as_of TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS news_articles (id TEXT PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL, source_url TEXT NOT NULL UNIQUE, category TEXT NOT NULL, published_at TEXT, fetched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, summary TEXT);
CREATE TABLE IF NOT EXISTS ai_conversations (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS ai_messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ai_conversations(id), role TEXT NOT NULL, content TEXT NOT NULL, structured_json TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, body TEXT NOT NULL, read_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_transactions_account_created ON transactions(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_news_category_published ON news_articles(category, published_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_account_external ON transactions(account_id, external_id) WHERE external_id IS NOT NULL;
