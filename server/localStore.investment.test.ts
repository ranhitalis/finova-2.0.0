import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseBrokerCsv } from "./brokerImport";

let dataDir: string;
let store: typeof import("./localStore");

describe("SQLite investment simulator", () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "finova-investment-"));
    process.env.FINOVA_DATA_DIR = dataDir;
    store = await import("./localStore");
  });

  afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it("starts without demo balances, positions or transactions", () => {
    const dashboard: any = store.getDashboard("missing-user");
    expect(dashboard.accounts).toEqual([]);
    expect(dashboard.positions).toEqual([]);
    expect(dashboard.transactions).toEqual([]);
    expect(() => store.buyAsset("missing-user", "SBER", "stock", 10, 32000)).toThrow("Недостаточно средств");
  });

  it("imports broker CSV rows, updates cash and deduplicates a repeated file", () => {
    const parsed = parseBrokerCsv("ID;Дата;Сумма;Описание;Тикер;Количество;Цена;Тип сделки\ncredit-1;01.12.2026;100000;Пополнение;;​​;;\ntrade-1;02.12.2026;-10000;Покупка акции;SBER;10;1000;buy");
    expect(parsed.rows).toHaveLength(2);
    const user: any = store.registerLocalUser("import@example.com", "password", "Иван Импорт");
    const first = store.importBrokerRows(user.user.id, parsed.rows, "batch-1");
    const second = store.importBrokerRows(user.user.id, parsed.rows, "batch-2");
    const dashboard: any = store.getDashboard(user.user.id);
    expect(first.imported).toBe(2);
    expect(second.skipped).toBe(2);
    expect(dashboard.accounts[0].balanceMinor).toBe(9000000);
    expect(dashboard.positions.find((position: any) => position.ticker === "SBER").quantity).toBe(10);
  });
});
