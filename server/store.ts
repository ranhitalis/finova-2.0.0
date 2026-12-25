import type { Request } from "express";
import type { BrokerRow } from "./brokerImport";

const usePostgres = Boolean(process.env.FINOVA_POSTGRES_URL?.startsWith("postgres"));
let postgres: typeof import("./pgStore") | undefined;
let sqlite: typeof import("./localStore") | undefined;
async function pg() {
  if (!postgres) postgres = await import("./pgStore");
  return postgres;
}
async function local() {
  if (!sqlite) sqlite = await import("./localStore");
  return sqlite;
}

export const storageMode = usePostgres ? "postgres" : "sqlite";
export async function getDashboard(userId: string) { return usePostgres ? (await pg()).getDashboard(userId) : (await local()).getDashboard(userId); }
export async function createInternalTransfer(userId: string, amountMinor: number, description: string) { return usePostgres ? (await pg()).createInternalTransfer(userId, amountMinor, description) : (await local()).createInternalTransfer(userId, amountMinor, description); }
export async function openDeposit(userId: string, name: string, principalMinor: number, annualRateBps: number, termMonths: number) { return usePostgres ? (await pg()).openDeposit(userId, name, principalMinor, annualRateBps, termMonths) : (await local()).openDeposit(userId, name, principalMinor, annualRateBps, termMonths); }
export async function buyAsset(userId: string, ticker: string, assetType: string, quantity: number, priceMinor: number) { return usePostgres ? (await pg()).buyAsset(userId, ticker, assetType, quantity, priceMinor) : (await local()).buyAsset(userId, ticker, assetType, quantity, priceMinor); }
export async function importBrokerRows(userId: string, rows: BrokerRow[], batchId: string) { return usePostgres ? (await pg()).importBrokerRows(userId, rows, batchId) : (await local()).importBrokerRows(userId, rows, batchId); }
export async function saveAiMessage(userId: string, role: string, content: string) { return usePostgres ? (await pg()).saveAiMessage(userId, role, content) : (await local()).saveAiMessage(userId, role, content); }
export async function getAiHistory(userId: string) { return usePostgres ? (await pg()).getAiHistory(userId) : (await local()).getAiHistory(userId); }
export async function registerLocalUser(email: string, password: string, name: string) { return usePostgres ? (await pg()).registerLocalUser(email, password, name) : (await local()).registerLocalUser(email, password, name); }
export async function loginLocalUser(email: string, password: string) { return usePostgres ? (await pg()).loginLocalUser(email, password) : (await local()).loginLocalUser(email, password); }
export async function getLocalUserFromRequest(req: Request) { return usePostgres ? (await pg()).getLocalUserFromRequest(req) : (await local()).getLocalUserFromRequest(req); }
export async function revokeLocalSession(token: string) { return usePostgres ? (await pg()).revokeLocalSession(token) : (await local()).revokeLocalSession(token); }
