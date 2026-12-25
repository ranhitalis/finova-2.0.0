import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Request } from "express";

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

const defaultUserId = "demo-user";
const existing = db.prepare("SELECT id FROM users WHERE id = ?").get(defaultUserId);
if (!existing) {
  const insertUser = db.prepare("INSERT INTO users (id, email, name, role) VALUES (?, ?, ?, ?)");
  const insertAccount = db.prepare("INSERT OR IGNORE INTO accounts (id, user_id, name, balance_minor) VALUES (?, ?, ?, ?)");
  const insertTx = db.prepare("INSERT INTO transactions (id, account_id, type, amount_minor, description) VALUES (?, ?, ?, ?, ?)");
  const insertPosition = db.prepare("INSERT OR IGNORE INTO positions (id, user_id, ticker, asset_type, quantity, average_price_minor, current_price_minor) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const seed = db.transaction(() => {
    insertUser.run(defaultUserId, "demo@finova.local", "Учебный профиль", "admin");
    insertAccount.run("acc-main", defaultUserId, "Основной счёт", 38439000);
    insertAccount.run("acc-saving", defaultUserId, "Накопительный счёт", 21000000);
    insertTx.run(crypto.randomUUID(), "acc-main", "credit", 2500000, "Пополнение счёта");
    insertTx.run(crypto.randomUUID(), "acc-main", "debit", -489000, "Яндекс Маркет");
    insertPosition.run("pos-sber", defaultUserId, "SBER", "stock", 120, 26500, 31200);
    insertPosition.run("pos-ofz", defaultUserId, "OFZ26241", "bond", 50, 98700, 100200);
    insertPosition.run("pos-btc", defaultUserId, "BTC", "crypto", 0.08, 560000000, 612000000);
  });
  seed();
}

export function getDashboard(userId = defaultUserId) {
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

export function saveAiMessage(userId: string, role: string, content: string) { db.prepare("INSERT INTO ai_messages (id,user_id,role,content) VALUES (?,?,?,?)").run(crypto.randomUUID(), userId, role, content); }
export function getAiHistory(userId = defaultUserId) { return db.prepare("SELECT role, content, created_at as createdAt FROM ai_messages WHERE user_id=? ORDER BY created_at DESC LIMIT 50").all(userId); }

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
  const seeded = db.prepare("SELECT id,password_hash FROM users WHERE id='demo-user'").get() as { id: string; password_hash?: string } | undefined;
  if (seeded && !seeded.password_hash) {
    db.prepare("UPDATE users SET email=?, name=?, password_hash=? WHERE id='demo-user'").run(normalized, name.trim(), hashPassword(password));
    return createSession("demo-user");
  }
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
