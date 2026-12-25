import crypto from "node:crypto";

export type BrokerRow = {
  externalId: string;
  tradeDate: string;
  amountMinor: number;
  currency: string;
  description: string;
  ticker?: string;
  assetType?: "stock" | "bond" | "crypto" | "fund";
  side?: "buy" | "sell";
  quantity?: number;
  priceMinor?: number;
};

const aliases: Record<string, string[]> = {
  externalId: ["id", "external_id", "externalid", "номер операции", "номер", "operation_id", "transaction_id"],
  tradeDate: ["date", "datetime", "timestamp", "дата", "дата операции", "время"],
  amount: ["amount", "sum", "value", "amount_minor", "сумма", "сумма операции", "сумма в валюте"],
  currency: ["currency", "валюта", "ccy"],
  description: ["description", "operation", "type", "назначение", "описание", "операция", "наименование"],
  ticker: ["ticker", "symbol", "instrument", "тикер", "инструмент", "код инструмента", "security"],
  assetType: ["asset_type", "assettype", "тип актива", "класс актива"],
  side: ["side", "direction", "сторона", "направление", "тип сделки"],
  quantity: ["quantity", "qty", "количество", "объем", "объём"],
  price: ["price", "unit_price", "цена", "цена сделки", "цена за единицу"],
};

function normalize(value: string) {
  return value.trim().toLowerCase().replace(/\ufeff/g, "").replace(/[._-]+/g, " ").replace(/\s+/g, " ");
}

function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];
    if (char === '"' && quoted && next === '"') { field += '"'; i += 1; continue; }
    if (char === '"') { quoted = !quoted; continue; }
    if (!quoted && char === delimiter) { row.push(field.trim()); field = ""; continue; }
    if (!quoted && (char === "\n" || char === "\r")) {
      if (char === "\r" && next === "\n") i += 1;
      row.push(field.trim()); field = "";
      if (row.some(value => value !== "")) rows.push(row);
      row = [];
      continue;
    }
    field += char;
  }
  if (field || row.length) { row.push(field.trim()); if (row.some(value => value !== "")) rows.push(row); }
  return rows;
}

function numberValue(raw: string | undefined) {
  if (!raw) return undefined;
  const clean = raw.trim().replace(/\s/g, "").replace(/₽|RUB|USD|EUR/gi, "").replace(/\.(?=\d{3}(?:\D|$))/g, "").replace(",", ".");
  const value = Number(clean.replace(/[^\d.+-]/g, ""));
  return Number.isFinite(value) ? value : undefined;
}

function amountMinor(raw: string | undefined, header: string) {
  const value = numberValue(raw);
  if (value === undefined) return undefined;
  return /minor|копе|цент/i.test(header) ? Math.round(value) : Math.round(value * 100);
}

function canonicalDate(raw: string | undefined) {
  if (!raw) return new Date().toISOString();
  const value = raw.trim();
  const match = value.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(.*)$/);
  if (match) {
    const [, day, month, year, rest] = match;
    const parsed = new Date(`${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}${rest ? `T${rest.trim()}` : "T00:00:00"}`);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function assetType(raw: string | undefined): BrokerRow["assetType"] {
  const value = normalize(raw ?? "");
  if (value.includes("bond") || value.includes("облигац")) return "bond";
  if (value.includes("crypto") || value.includes("крипт")) return "crypto";
  if (value.includes("fund") || value.includes("фонд") || value.includes("etf")) return "fund";
  return "stock";
}

function sideValue(raw: string | undefined, description: string): BrokerRow["side"] {
  const value = normalize(`${raw ?? ""} ${description}`);
  if (value.includes("sell") || value.includes("продаж") || value.includes("прода") || value.includes("списан")) return "sell";
  if (value.includes("buy") || value.includes("покуп") || value.includes("куплен")) return "buy";
  return undefined;
}

export function parseBrokerCsv(input: string): { rows: BrokerRow[]; warnings: string[] } {
  if (Buffer.byteLength(input, "utf8") > 5 * 1024 * 1024) throw new Error("Файл слишком большой: максимум 5 МБ");
  const firstLine = input.split(/\r?\n/, 1)[0] ?? "";
  const candidates = [";", "\t", ","];
  const delimiter = candidates.sort((a, b) => (firstLine.split(b).length - firstLine.split(a).length))[0];
  const matrix = parseDelimited(input, delimiter);
  if (matrix.length < 2) throw new Error("Выписка не содержит строк операций");
  const headers = matrix[0].map(normalize);
  const find = (key: keyof typeof aliases) => {
    const names = aliases[key];
    return headers.findIndex(header => names.some(name => normalize(name) === header));
  };
  const indexes = { externalId: find("externalId"), date: find("tradeDate"), amount: find("amount"), currency: find("currency"), description: find("description"), ticker: find("ticker"), assetType: find("assetType"), side: find("side"), quantity: find("quantity"), price: find("price") };
  if (indexes.amount < 0) throw new Error("Не найдена колонка суммы. Поддерживаются: Сумма / Amount / amount_minor");
  const warnings: string[] = [];
  const rows: BrokerRow[] = [];
  for (let i = 1; i < matrix.length; i += 1) {
    const cells = matrix[i];
    const get = (index: number) => index >= 0 ? cells[index] : undefined;
    const description = get(indexes.description)?.trim() || "Операция из брокерской выписки";
    const amount = amountMinor(get(indexes.amount), headers[indexes.amount]);
    if (amount === undefined || amount === 0) { warnings.push(`Строка ${i + 1}: пропущена — некорректная или нулевая сумма`); continue; }
    const ticker = get(indexes.ticker)?.trim().toUpperCase() || undefined;
    const quantity = numberValue(get(indexes.quantity));
    const price = amountMinor(get(indexes.price), headers[indexes.price] ?? "");
    const side = sideValue(get(indexes.side), description);
    const externalId = get(indexes.externalId)?.trim() || crypto.createHash("sha256").update(JSON.stringify(cells)).digest("hex").slice(0, 32);
    rows.push({ externalId, tradeDate: canonicalDate(get(indexes.date)), amountMinor: amount, currency: (get(indexes.currency)?.trim().toUpperCase() || "RUB").slice(0, 3), description, ticker, assetType: ticker ? assetType(get(indexes.assetType)) : undefined, side, quantity, priceMinor: price });
  }
  if (!rows.length) throw new Error("Не удалось распознать ни одной операции");
  return { rows, warnings };
}
