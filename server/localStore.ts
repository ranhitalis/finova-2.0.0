import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Request } from "express";
import type { BrokerRow } from "./brokerImport";

const dataDir = process.env.FINOVA_DATA_DIR || path.resolve(process.cwd(), ".data");
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, "finova.sqlite"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'RUB', balance_minor INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS transactions (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, type TEXT NOT NULL, amount_minor INTEGER NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'posted', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS deposits (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, account_id TEXT NOT NULL, name TEXT NOT NULL, principal_minor INTEGER NOT NULL, annual_rate_bps INTEGER NOT NULL, term_months INTEGER NOT NULL, opened_at TEXT NOT NULL, maturity_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active');
CREATE TABLE IF NOT EXISTS positions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, ticker TEXT NOT NULL, asset_type TEXT NOT NULL, quantity REAL NOT NULL, average_price_minor INTEGER NOT NULL, current_price_minor INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'RUB');
CREATE TABLE IF NOT EXISTS ai_messages (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
`);
try { db.exec("ALTER TABLE users ADD COLUMN password_hash TEXT"); } catch { /* already migrated */ }
for (const statement of [
  "ALTER TABLE transactions ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB'",
  "ALTER TABLE transactions ADD COLUMN source_type TEXT NOT NULL DEFAULT 'manual'",
  "ALTER TABLE transactions ADD COLUMN external_id TEXT",
  "ALTER TABLE transactions ADD COLUMN instrument_id TEXT",
  "ALTER TABLE transactions ADD COLUMN trade_date TEXT",
  "ALTER TABLE transactions ADD COLUMN import_batch_id TEXT",
]) { try { db.exec(statement); } catch { /* already migrated */ } }
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_account_external ON transactions(account_id, external_id) WHERE external_id IS NOT NULL");

// Версии до 1.1 автоматически создавали demo-user с выдуманными остатками.
// Удаляем только незарегистрированный технический профиль; реальные профили не затрагиваются.
const legacyDemo = db.prepare("SELECT id, password_hash FROM users WHERE id='demo-user' AND email='demo@finova.local'").get() as { id: string; password_hash?: string } | undefined;
if (legacyDemo && !legacyDemo.password_hash) {
  db.transaction(() => {
    db.prepare("DELETE FROM transactions WHERE account_id IN (SELECT id FROM accounts WHERE user_id='demo-user')").run();
    db.prepare("DELETE FROM deposits WHERE user_id='demo-user'").run();
    db.prepare("DELETE FROM positions WHERE user_id='demo-user'").run();
    db.prepare("DELETE FROM ai_messages WHERE user_id='demo-user'").run();
    db.prepare("DELETE FROM sessions WHERE user_id='demo-user'").run();
    db.prepare("DELETE FROM accounts WHERE user_id='demo-user'").run();
    db.prepare("DELETE FROM users WHERE id='demo-user'").run();
  })();
}

export function getDashboard(userId: string) {
  const accounts = db.prepare("SELECT id, name, balance_minor as balanceMinor, currency, status FROM accounts WHERE user_id = ? ORDER BY created_at").all(userId);
  const transactions = db.prepare("SELECT t.id, t.type, t.amount_minor as amountMinor, t.description, t.created_at as createdAt, a.name as accountName FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE a.user_id=? ORDER BY t.created_at DESC LIMIT 20").all(userId);
  const positions = db.prepare("SELECT ticker, asset_type as assetType, quantity, average_price_minor as averagePriceMinor, current_price_minor as currentPriceMinor, (quantity * (current_price_minor - average_price_minor)) as pnlMinor FROM positions WHERE user_id=?").all(userId);
  const deposits = db.prepare("SELECT id, name, principal_minor as principalMinor, annual_rate_bps as annualRateBps, term_months as termMonths, opened_at as openedAt, maturity_at as maturityAt, status FROM deposits WHERE user_id=? ORDER BY opened_at DESC").all(userId);
  return { accounts, transactions, positions, deposits };
}

export function createInternalTransfer(userId: string, amountMinor: number, description: string) {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new Error("Сумма должна быть положительной");
  const tx = db.transaction(() => {
    const account = db.prepare("SELECT id, balance_minor as balanceMinor FROM accounts WHERE user_id=? ORDER BY created_at LIMIT 1").get(userId) as { id: string; balanceMinor: number } | undefined;
    if (!account || account.balanceMinor < amountMinor) throw new Error("Недостаточно средств");
    db.prepare("UPDATE accounts SET balance_minor=balance_minor-? WHERE id=?").run(amountMinor, account.id);
    db.prepare("INSERT INTO transactions (id, account_id, type, amount_minor, description) VALUES (?, ?, 'debit', ?, ?)").run(crypto.randomUUID(), account.id, -amountMinor, description || "Внутренний перевод");
    return db.prepare("SELECT balance_minor as balanceMinor FROM accounts WHERE id=?").get(account.id) as { balanceMinor: number };
  });
  return tx();
}

export function openDeposit(userId: string, name: string, principalMinor: number, annualRateBps: number, termMonths: number) {
  if (principalMinor <= 0 || annualRateBps <= 0 || termMonths <= 0) throw new Error("Проверьте параметры вклада");
  const id = crypto.randomUUID();
  const opened = new Date();
  const maturity = new Date(opened); maturity.setMonth(maturity.getMonth() + termMonths);
  const tx = db.transaction(() => {
    const account = db.prepare("SELECT id, balance_minor as balanceMinor FROM accounts WHERE user_id=? ORDER BY created_at LIMIT 1").get(userId) as { id: string; balanceMinor: number } | undefined;
    if (!account || account.balanceMinor < principalMinor) throw new Error("Недостаточно средств для вклада");
    db.prepare("UPDATE accounts SET balance_minor=balance_minor-? WHERE id=?").run(principalMinor, account.id);
    db.prepare("INSERT INTO deposits (id,user_id,account_id,name,principal_minor,annual_rate_bps,term_months,opened_at,maturity_at) VALUES (?,?,?,?,?,?,?,?,?)").run(id,userId,account.id,name,principalMinor,annualRateBps,termMonths,opened.toISOString(),maturity.toISOString());
    db.prepare("INSERT INTO transactions (id,account_id,type,amount_minor,description) VALUES (?,?,?,?,?)").run(crypto.randomUUID(),account.id,"deposit",-principalMinor,`Открытие вклада «${name}»`);
  });
  tx(); return { id, name, principalMinor, annualRateBps, termMonths, maturityAt: maturity.toISOString() };
}

export function buyAsset(userId: string, ticker: string, assetType: string, quantity: number, priceMinor: number) {
  if (!ticker.trim() || !Number.isFinite(quantity) || quantity <= 0 || !Number.isInteger(priceMinor) || priceMinor <= 0) throw new Error("Проверьте параметры сделки");
  const normalizedTicker = ticker.trim().toUpperCase();
  const totalMinor = Math.round(quantity * priceMinor);
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) throw new Error("Некорректная сумма сделки");
  return db.transaction(() => {
    const account = db.prepare("SELECT id, balance_minor as balanceMinor FROM accounts WHERE user_id=? ORDER BY created_at LIMIT 1").get(userId) as { id: string; balanceMinor: number } | undefined;
    if (!account || account.balanceMinor < totalMinor) throw new Error("Недостаточно средств для покупки");
    const position = db.prepare("SELECT id, quantity, average_price_minor as averagePriceMinor FROM positions WHERE user_id=? AND ticker=?").get(userId, normalizedTicker) as { id: string; quantity: number; averagePriceMinor: number } | undefined;
    db.prepare("UPDATE accounts SET balance_minor=balance_minor-? WHERE id=?").run(totalMinor, account.id);
    if (position) {
      const nextQuantity = Number(position.quantity) + quantity;
      const nextAverage = Math.round(((Number(position.quantity) * Number(position.averagePriceMinor)) + totalMinor) / nextQuantity);
      db.prepare("UPDATE positions SET quantity=?, average_price_minor=?, current_price_minor=?, asset_type=? WHERE id=?").run(nextQuantity, nextAverage, priceMinor, assetType, position.id);
    } else {
      db.prepare("INSERT INTO positions (id,user_id,ticker,asset_type,quantity,average_price_minor,current_price_minor) VALUES (?,?,?,?,?,?,?)").run(crypto.randomUUID(), userId, normalizedTicker, assetType, quantity, priceMinor, priceMinor);
    }
    db.prepare("INSERT INTO transactions (id,account_id,type,amount_minor,description) VALUES (?,?,?,?,?)").run(crypto.randomUUID(), account.id, "investment", -totalMinor, `Покупка ${normalizedTicker} · ${quantity} ед.`);
    return { ticker: normalizedTicker, quantity, priceMinor, totalMinor };
  })();
}

export function importBrokerRows(userId: string, rows: BrokerRow[], batchId: string) {
  if (!rows.length) throw new Error("Выписка не содержит операций");
  return db.transaction(() => {
    const account = db.prepare("SELECT id FROM accounts WHERE user_id=? ORDER BY created_at LIMIT 1").get(userId) as { id: string } | undefined;
    if (!account) throw new Error("У пользователя нет счёта для импорта");
    let imported = 0;
    let skipped = 0;
    const warnings: string[] = [];
    for (const row of rows) {
      const inserted = db.prepare("INSERT OR IGNORE INTO transactions (id,account_id,type,amount_minor,currency,description,status,created_at,source_type,external_id,instrument_id,trade_date,import_batch_id) VALUES (?,?,?,?,?,?,?, ?,?,?,?,?,?)")
        .run(crypto.randomUUID(), account.id, "broker_import", row.amountMinor, row.currency, row.description, "posted", row.tradeDate, "broker_statement", row.externalId, row.ticker ?? null, row.tradeDate, batchId);
      if (!inserted.changes) { skipped += 1; continue; }
      imported += 1;
      db.prepare("UPDATE accounts SET balance_minor=balance_minor+? WHERE id=?").run(row.amountMinor, account.id);
      if (!row.ticker || !row.quantity || row.quantity <= 0) continue;
      const side = row.side ?? (row.amountMinor < 0 ? "buy" : "sell");
      const priceMinor = row.priceMinor && row.priceMinor > 0 ? row.priceMinor : Math.max(1, Math.round(Math.abs(row.amountMinor) / row.quantity));
      const position = db.prepare("SELECT id,quantity,average_price_minor as averagePriceMinor FROM positions WHERE user_id=? AND ticker=?").get(userId, row.ticker) as { id: string; quantity: number; averagePriceMinor: number } | undefined;
      if (side === "buy") {
        if (position) {
          const nextQuantity = Number(position.quantity) + row.quantity;
          const nextAverage = Math.round(((Number(position.quantity) * Number(position.averagePriceMinor)) + (row.quantity * priceMinor)) / nextQuantity);
          db.prepare("UPDATE positions SET quantity=?,average_price_minor=?,current_price_minor=?,asset_type=? WHERE id=?").run(nextQuantity, nextAverage, priceMinor, row.assetType ?? "stock", position.id);
        } else {
          db.prepare("INSERT INTO positions (id,user_id,ticker,asset_type,quantity,average_price_minor,current_price_minor,currency) VALUES (?,?,?,?,?,?,?,?)").run(crypto.randomUUID(), userId, row.ticker, row.assetType ?? "stock", row.quantity, priceMinor, priceMinor, row.currency);
        }
      } else if (position) {
        const nextQuantity = Number(position.quantity) - row.quantity;
        if (nextQuantity < -1e-9) warnings.push(`${row.ticker}: продажа превышает импортированное количество, позиция не изменена`);
        else if (nextQuantity <= 1e-9) db.prepare("DELETE FROM positions WHERE id=?").run(position.id);
        else db.prepare("UPDATE positions SET quantity=?,current_price_minor=? WHERE id=?").run(nextQuantity, priceMinor, position.id);
      } else {
        warnings.push(`${row.ticker}: продажа пропущена в портфеле — позиция не была импортирована`);
      }
    }
    return { batchId, imported, skipped, warnings };
  })();
}

export function saveAiMessage(userId: string, role: string, content: string) { db.prepare("INSERT INTO ai_messages (id,user_id,role,content) VALUES (?,?,?,?)").run(crypto.randomUUID(), userId, role, content); }
export function getAiHistory(userId: string) { return db.prepare("SELECT role, content, created_at as createdAt FROM ai_messages WHERE user_id=? ORDER BY created_at DESC LIMIT 50").all(userId); }

function hashPassword(password: string) {
  const salt = crypto.randomBytes(16).toString("hex");
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
}
function verifyPassword(password: string, encoded: string) {
  const [salt, key] = encoded.split(":");
  if (!salt || !key) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(actual, Buffer.from(key, "hex"));
}
function createSession(userId: string) {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare("INSERT INTO sessions (id,user_id,expires_at) VALUES (?,?,?)").run(token, userId, expires);
  return { token, expiresAt: expires, user: db.prepare("SELECT id,email,name,role FROM users WHERE id=?").get(userId) };
}
export function registerLocalUser(email: string, password: string, name: string) {
  const normalized = email.trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(normalized) || password.length < 6 || name.trim().split(/\s+/).length < 2) throw new Error("Введите имя и фамилию, корректный email и пароль от 6 символов");
  if (db.prepare("SELECT id FROM users WHERE email=?").get(normalized)) throw new Error("Пользователь с таким email уже существует");
  const id = crypto.randomUUID();
  db.transaction(() => {
    db.prepare("INSERT INTO users (id,email,name,password_hash) VALUES (?,?,?,?)").run(id, normalized, name.trim(), hashPassword(password));
    db.prepare("INSERT INTO accounts (id,user_id,name,balance_minor) VALUES (?,?,?,?)").run(crypto.randomUUID(), id, "Основной счёт", 0);
    db.prepare("INSERT INTO accounts (id,user_id,name,balance_minor) VALUES (?,?,?,?)").run(crypto.randomUUID(), id, "Накопительный счёт", 0);
  })();
  return createSession(id);
}
export function loginLocalUser(email: string, password: string) {
  const row = db.prepare("SELECT id,password_hash FROM users WHERE email=?").get(email.trim().toLowerCase()) as { id: string; password_hash?: string } | undefined;
  if (!row?.password_hash || !verifyPassword(password, row.password_hash)) throw new Error("Неверный email или пароль");
  return createSession(row.id);
}
export function getLocalUserFromRequest(req: Request) {
  const match = req.headers.cookie?.match(/(?:^|; )finova_local_session=([^;]+)/);
  if (!match) return null;
  return db.prepare("SELECT u.id,u.email,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at > ?").get(match[1], new Date().toISOString()) as { id: string; email: string; name: string; role: string } | null;
}
export function revokeLocalSession(token: string) { db.prepare("DELETE FROM sessions WHERE id=?").run(token); }
