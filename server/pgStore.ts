import { Pool, type PoolClient } from "pg";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Request } from "express";
import type { BrokerRow } from "./brokerImport";

const connectionString = process.env.FINOVA_POSTGRES_URL;
if (!connectionString || !connectionString.startsWith("postgres")) {
  throw new Error("PostgreSQL store requires a postgres FINOVA_POSTGRES_URL");
}

export const pool = new Pool({
  connectionString,
  max: 10,
  idleTimeoutMillis: 240_000,
  connectionTimeoutMillis: 10_000,
  ssl: /sslmode=require/i.test(connectionString) ? { rejectUnauthorized: false } : undefined,
});

let schemaReady: Promise<void> | undefined;
async function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const sql = fs.readFileSync(path.resolve(process.cwd(), "services/migrations/postgres/001_init.sql"), "utf8");
      const client = await pool.connect();
      try {
        for (const statement of sql.split(";").map(s => s.trim()).filter(Boolean)) await client.query(statement);
      } finally {
        client.release();
      }
    })().catch(error => { schemaReady = undefined; throw error; });
  }
  return schemaReady;
}

function hashPassword(password: string) {
  const salt = crypto.randomBytes(16).toString("hex");
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
}
function verifyPassword(password: string, encoded: string) {
  const [salt, key] = encoded.split(":");
  if (!salt || !key) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(key, "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}
async function withClient<T>(fn: (client: PoolClient) => Promise<T>) {
  await ensureSchema();
  const client = await pool.connect();
  try { return await fn(client); } finally { client.release(); }
}

export async function getDashboard(userId: string) {
  return withClient(async client => {
    const [accounts, transactions, positions, deposits] = await Promise.all([
      client.query("SELECT id, name, balance_minor AS \"balanceMinor\", currency, status FROM accounts WHERE user_id=$1 ORDER BY created_at", [userId]),
      client.query("SELECT t.id, t.type, t.amount_minor AS \"amountMinor\", t.description, t.created_at AS \"createdAt\", a.name AS \"accountName\" FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE a.user_id=$1 ORDER BY t.created_at DESC LIMIT 20", [userId]),
      client.query("SELECT ticker, asset_type AS \"assetType\", quantity, average_price_minor AS \"averagePriceMinor\", current_price_minor AS \"currentPriceMinor\", (quantity * (current_price_minor - average_price_minor)) AS \"pnlMinor\" FROM positions WHERE user_id=$1", [userId]),
      client.query("SELECT id, name, principal_minor AS \"principalMinor\", annual_rate_bps AS \"annualRateBps\", term_months AS \"termMonths\", opened_at AS \"openedAt\", maturity_at AS \"maturityAt\", status FROM deposits WHERE user_id=$1 ORDER BY opened_at DESC", [userId]),
    ]);
    return { accounts: accounts.rows, transactions: transactions.rows, positions: positions.rows, deposits: deposits.rows };
  });
}

export async function createInternalTransfer(userId: string, amountMinor: number, description: string) {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new Error("Сумма должна быть положительной");
  return withClient(async client => {
    await client.query("BEGIN");
    try {
      const account = (await client.query("SELECT id, balance_minor AS \"balanceMinor\" FROM accounts WHERE user_id=$1 ORDER BY created_at LIMIT 1 FOR UPDATE", [userId])).rows[0] as { id: string; balanceMinor: number } | undefined;
      if (!account || Number(account.balanceMinor) < amountMinor) throw new Error("Недостаточно средств");
      await client.query("UPDATE accounts SET balance_minor=balance_minor-$1 WHERE id=$2", [amountMinor, account.id]);
      await client.query("INSERT INTO transactions (id,account_id,type,amount_minor,description,idempotency_key) VALUES ($1,$2,'debit',$3,$4,$5)", [crypto.randomUUID(), account.id, -amountMinor, description || "Внутренний перевод", crypto.randomUUID()]);
      await client.query("COMMIT");
      return (await client.query("SELECT balance_minor AS \"balanceMinor\" FROM accounts WHERE id=$1", [account.id])).rows[0];
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  });
}

export async function openDeposit(userId: string, name: string, principalMinor: number, annualRateBps: number, termMonths: number) {
  if (principalMinor <= 0 || annualRateBps <= 0 || termMonths <= 0) throw new Error("Проверьте параметры вклада");
  const id = crypto.randomUUID(); const opened = new Date(); const maturity = new Date(opened); maturity.setMonth(maturity.getMonth() + termMonths);
  return withClient(async client => {
    await client.query("BEGIN");
    try {
      const account = (await client.query("SELECT id, balance_minor AS \"balanceMinor\" FROM accounts WHERE user_id=$1 ORDER BY created_at LIMIT 1 FOR UPDATE", [userId])).rows[0] as { id: string; balanceMinor: number } | undefined;
      if (!account || Number(account.balanceMinor) < principalMinor) throw new Error("Недостаточно средств для вклада");
      await client.query("UPDATE accounts SET balance_minor=balance_minor-$1 WHERE id=$2", [principalMinor, account.id]);
      await client.query("INSERT INTO deposits (id,user_id,account_id,name,principal_minor,annual_rate_bps,term_months,opened_at,maturity_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [id,userId,account.id,name,principalMinor,annualRateBps,termMonths,opened.toISOString(),maturity.toISOString()]);
      await client.query("INSERT INTO transactions (id,account_id,type,amount_minor,description,idempotency_key) VALUES ($1,$2,'deposit',$3,$4,$5)", [crypto.randomUUID(),account.id,-principalMinor,`Открытие вклада «${name}»`,crypto.randomUUID()]);
      await client.query("COMMIT");
      return { id, name, principalMinor, annualRateBps, termMonths, maturityAt: maturity.toISOString() };
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  });
}

export async function buyAsset(userId: string, ticker: string, assetType: string, quantity: number, priceMinor: number) {
  if (!ticker.trim() || !Number.isFinite(quantity) || quantity <= 0 || !Number.isInteger(priceMinor) || priceMinor <= 0) throw new Error("Проверьте параметры сделки");
  const normalizedTicker = ticker.trim().toUpperCase();
  const totalMinor = Math.round(quantity * priceMinor);
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) throw new Error("Некорректная сумма сделки");
  return withClient(async client => {
    await client.query("BEGIN");
    try {
      const account = (await client.query("SELECT id, balance_minor AS \"balanceMinor\" FROM accounts WHERE user_id=$1 ORDER BY created_at LIMIT 1 FOR UPDATE", [userId])).rows[0] as { id: string; balanceMinor: number } | undefined;
      if (!account || Number(account.balanceMinor) < totalMinor) throw new Error("Недостаточно средств для покупки");
      const position = (await client.query("SELECT id, quantity, average_price_minor AS \"averagePriceMinor\" FROM positions WHERE user_id=$1 AND ticker=$2 FOR UPDATE", [userId, normalizedTicker])).rows[0] as { id: string; quantity: number; averagePriceMinor: number } | undefined;
      await client.query("UPDATE accounts SET balance_minor=balance_minor-$1 WHERE id=$2", [totalMinor, account.id]);
      if (position) {
        const nextQuantity = Number(position.quantity) + quantity;
        const nextAverage = Math.round(((Number(position.quantity) * Number(position.averagePriceMinor)) + totalMinor) / nextQuantity);
        await client.query("UPDATE positions SET quantity=$1, average_price_minor=$2, current_price_minor=$3, asset_type=$4 WHERE id=$5", [nextQuantity, nextAverage, priceMinor, assetType, position.id]);
      } else {
        await client.query("INSERT INTO positions (id,user_id,ticker,asset_type,quantity,average_price_minor,current_price_minor) VALUES ($1,$2,$3,$4,$5,$6,$7)", [crypto.randomUUID(), userId, normalizedTicker, assetType, quantity, priceMinor, priceMinor]);
      }
      await client.query("INSERT INTO transactions (id,account_id,type,amount_minor,description,idempotency_key) VALUES ($1,$2,'investment',$3,$4,$5)", [crypto.randomUUID(), account.id, -totalMinor, `Покупка ${normalizedTicker} · ${quantity} ед.`, crypto.randomUUID()]);
      await client.query("COMMIT");
      return { ticker: normalizedTicker, quantity, priceMinor, totalMinor };
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  });
}

export async function importBrokerRows(userId: string, rows: BrokerRow[], batchId: string) {
  if (!rows.length) throw new Error("Выписка не содержит операций");
  return withClient(async client => {
    await client.query("BEGIN");
    try {
      const account = (await client.query("SELECT id FROM accounts WHERE user_id=$1 ORDER BY created_at LIMIT 1 FOR UPDATE", [userId])).rows[0] as { id: string } | undefined;
      if (!account) throw new Error("У пользователя нет счёта для импорта");
      let imported = 0;
      let skipped = 0;
      const warnings: string[] = [];
      for (const row of rows) {
        const inserted = await client.query("INSERT INTO transactions (id,account_id,type,amount_minor,currency,description,status,created_at,source_type,external_id,instrument_id,trade_date,import_batch_id) VALUES ($1,$2,'broker_import',$3,$4,$5,'posted',$6,'broker_statement',$7,$8,$6,$9) ON CONFLICT DO NOTHING", [crypto.randomUUID(), account.id, row.amountMinor, row.currency, row.description, row.tradeDate, row.externalId, row.ticker ?? null, batchId]);
        if (!inserted.rowCount) { skipped += 1; continue; }
        imported += 1;
        await client.query("UPDATE accounts SET balance_minor=balance_minor+$1 WHERE id=$2", [row.amountMinor, account.id]);
        if (!row.ticker || !row.quantity || row.quantity <= 0) continue;
        const side = row.side ?? (row.amountMinor < 0 ? "buy" : "sell");
        const priceMinor = row.priceMinor && row.priceMinor > 0 ? row.priceMinor : Math.max(1, Math.round(Math.abs(row.amountMinor) / row.quantity));
        const position = (await client.query("SELECT id,quantity,average_price_minor AS \"averagePriceMinor\" FROM positions WHERE user_id=$1 AND ticker=$2 FOR UPDATE", [userId, row.ticker])).rows[0] as { id: string; quantity: number; averagePriceMinor: number } | undefined;
        if (side === "buy") {
          if (position) {
            const nextQuantity = Number(position.quantity) + row.quantity;
            const nextAverage = Math.round(((Number(position.quantity) * Number(position.averagePriceMinor)) + (row.quantity * priceMinor)) / nextQuantity);
            await client.query("UPDATE positions SET quantity=$1,average_price_minor=$2,current_price_minor=$3,asset_type=$4 WHERE id=$5", [nextQuantity, nextAverage, priceMinor, row.assetType ?? "stock", position.id]);
          } else {
            await client.query("INSERT INTO positions (id,user_id,ticker,asset_type,quantity,average_price_minor,current_price_minor,currency) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [crypto.randomUUID(), userId, row.ticker, row.assetType ?? "stock", row.quantity, priceMinor, priceMinor, row.currency]);
          }
        } else if (position) {
          const nextQuantity = Number(position.quantity) - row.quantity;
          if (nextQuantity < -1e-9) warnings.push(`${row.ticker}: продажа превышает импортированное количество, позиция не изменена`);
          else if (nextQuantity <= 1e-9) await client.query("DELETE FROM positions WHERE id=$1", [position.id]);
          else await client.query("UPDATE positions SET quantity=$1,current_price_minor=$2 WHERE id=$3", [nextQuantity, priceMinor, position.id]);
        } else warnings.push(`${row.ticker}: продажа пропущена в портфеле — позиция не была импортирована`);
      }
      await client.query("COMMIT");
      return { batchId, imported, skipped, warnings };
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  });
}

export async function saveAiMessage(userId: string, role: string, content: string) {
  return withClient(async client => {
    const conversation = (await client.query("SELECT id FROM ai_conversations WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1", [userId])).rows[0] as { id: string } | undefined;
    const conversationId = conversation?.id ?? crypto.randomUUID();
    if (!conversation) await client.query("INSERT INTO ai_conversations (id,user_id,title) VALUES ($1,$2,$3)", [conversationId,userId,"Диалог Finova"]);
    await client.query("INSERT INTO ai_messages (id,conversation_id,role,content) VALUES ($1,$2,$3,$4)", [crypto.randomUUID(),conversationId,role,content]);
  });
}
export async function getAiHistory(userId: string) {
  return withClient(async client => (await client.query("SELECT m.role, m.content, m.created_at AS \"createdAt\" FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id WHERE c.user_id=$1 ORDER BY m.created_at DESC LIMIT 50", [userId])).rows);
}

async function createSession(userId: string) {
  const token = crypto.randomUUID(); const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  return withClient(async client => {
    await client.query("INSERT INTO sessions (id,user_id,expires_at) VALUES ($1,$2,$3)", [token,userId,expires.toISOString()]);
    const user = (await client.query("SELECT id,email,name,role FROM users WHERE id=$1", [userId])).rows[0];
    return { token, expiresAt: expires.toISOString(), user };
  });
}
export async function registerLocalUser(email: string, password: string, name: string) {
  const normalized = email.trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(normalized) || password.length < 6 || name.trim().split(/\s+/).length < 2) throw new Error("Введите имя и фамилию, корректный email и пароль от 6 символов");
  return withClient(async client => {
    await client.query("BEGIN");
    try {
      const id = crypto.randomUUID();
      await client.query("INSERT INTO users (id,email,name,password_hash) VALUES ($1,$2,$3,$4)", [id,normalized,name.trim(),hashPassword(password)]);
      await client.query("INSERT INTO accounts (id,user_id,name,balance_minor) VALUES ($1,$2,$3,0),($4,$2,$5,0)", [crypto.randomUUID(),id,"Основной счёт",crypto.randomUUID(),"Накопительный счёт"]);
      await client.query("COMMIT");
      return createSession(id);
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  });
}
export async function loginLocalUser(email: string, password: string) {
  return withClient(async client => {
    const row = (await client.query("SELECT id,password_hash FROM users WHERE email=$1", [email.trim().toLowerCase()])).rows[0] as { id: string; password_hash?: string } | undefined;
    if (!row?.password_hash || !verifyPassword(password,row.password_hash)) throw new Error("Неверный email или пароль");
    return createSession(row.id);
  });
}
export async function getLocalUserFromRequest(req: Request) {
  const token = req.headers.cookie?.match(/(?:^|; )finova_local_session=([^;]+)/)?.[1];
  if (!token) return null;
  return withClient(async client => (await client.query("SELECT u.id,u.email,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=$1 AND s.expires_at > now()", [token])).rows[0] ?? null);
}
export async function revokeLocalSession(token: string) { return withClient(async client => { await client.query("DELETE FROM sessions WHERE id=$1", [token]); }); }
