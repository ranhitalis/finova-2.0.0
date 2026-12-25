import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let dataDir: string;
let store: typeof import("./localStore");

describe("SQLite investment simulator", () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "finova-investment-"));
    process.env.FINOVA_DATA_DIR = dataDir;
    store = await import("./localStore");
  });

  afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it("buys an asset, records a debit and averages an existing position", () => {
    const before: any = store.getDashboard("demo-user");
    const mainBefore = Number(before.accounts.find((account: any) => account.id === "acc-main")?.balanceMinor);
    const result = store.buyAsset("demo-user", "SBER", "stock", 10, 32000);
    const after: any = store.getDashboard("demo-user");
    const mainAfter = Number(after.accounts.find((account: any) => account.id === "acc-main")?.balanceMinor);
    const position: any = after.positions.find((item: any) => item.ticker === "SBER");

    expect(result.totalMinor).toBe(320000);
    expect(mainAfter).toBe(mainBefore - 320000);
    expect(position.quantity).toBe(130);
    expect(position.averagePriceMinor).toBe(Math.round((120 * 26500 + 320000) / 130));
    expect(after.transactions.some((transaction: any) => transaction.description.includes("Покупка SBER"))).toBe(true);
  });
});
