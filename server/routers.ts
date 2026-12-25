import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { buyAsset, createInternalTransfer, getAiHistory, getDashboard, openDeposit, saveAiMessage, registerLocalUser, loginLocalUser, getLocalUserFromRequest, revokeLocalSession } from "./store";

const localSessionCookie = {
  httpOnly: true,
  sameSite: process.env.NODE_ENV === "production" ? "none" as const : "lax" as const,
  secure: process.env.NODE_ENV === "production",
  maxAge: 30 * 24 * 60 * 60 * 1000,
};

async function requireLocalUser(req: Parameters<typeof getLocalUserFromRequest>[0]) {
  const user = await getLocalUserFromRequest(req);
  if (!user) throw new TRPCError({ code: "UNAUTHORIZED", message: "Требуется войти в аккаунт Finova" });
  return user.id;
}

const fallbackNews = [
  { id: "fallback-1", tag: "МАКРО", title: "Макроэкономические индикаторы и решения центральных банков", source: "Google News · Экономика", sourceUrl: "https://news.google.com/search?q=%D0%BC%D0%B0%D0%BA%D1%80%D0%BE%D1%8D%D0%BA%D0%BE%D0%BD%D0%BE%D0%BC%D0%B8%D0%BA%D0%B0", publishedAt: new Date().toISOString(), impact: "Анализ AI доступен" },
  { id: "fallback-2", tag: "БИРЖА", title: "Динамика акций, облигаций и биржевых индексов", source: "Google News · Биржа", sourceUrl: "https://news.google.com/search?q=%D0%B1%D0%B8%D1%80%D0%B6%D0%B0+%D0%B0%D0%BA%D1%86%D0%B8%D0%B8+%D0%BE%D0%B1%D0%BB%D0%B8%D0%B3%D0%B0%D1%86%D0%B8%D0%B8", publishedAt: new Date().toISOString(), impact: "Анализ AI доступен" },
  { id: "fallback-3", tag: "КРИПТО", title: "Новости крипторынка, Bitcoin, Ethereum и регулирования", source: "Google News · Крипто", sourceUrl: "https://news.google.com/search?q=%D0%BA%D1%80%D0%B8%D0%BF%D1%82%D0%BE+Bitcoin+Ethereum", publishedAt: new Date().toISOString(), impact: "Высокая волатильность" },
];

function decodeXml(value: string) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}

async function fetchMarketNews(category = "all") {
  const query = category === "all"
    ? "(экономика OR макроэкономика OR инвестиции OR биржа OR акции OR облигации OR криптовалюта OR Bitcoin OR Ethereum)"
    : category === "мир"
      ? "(мировая экономика OR ФРС OR ЕЦБ OR мировые рынки OR глобальные инвестиции)"
      : `(${category} OR ${category} рынок) инвестиции экономика`;
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=ru&gl=RU&ceid=RU:ru`;
  try {
    const response = await fetch(url, { headers: { "user-agent": "Finova/1.0" }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`RSS ${response.status}`);
    const xml = await response.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 12).map((match, index) => {
      const item = match[1];
      const read = (tag: string) => decodeXml(item.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`))?.[1] ?? "");
      const rawTitle = read("title");
      const source = read("source") || "Google News";
      const link = item.match(/<link>([\s\S]*?)<\/link>/)?.[1]?.trim() || "https://news.google.com/";
      return { id: `news-${index}-${Date.now()}`, tag: category === "all" ? "РЫНОК" : category.toUpperCase(), title: rawTitle, source, sourceUrl: link, publishedAt: read("pubDate"), impact: "Анализ AI доступен" };
    }).filter(item => item.title);
    return items.length ? items : fallbackNews;
  } catch (error) {
    console.warn("[News] RSS unavailable", error instanceof Error ? error.message : error);
    return fallbackNews;
  }
}

async function createMarketInsight(question: string, runtimeApiKey?: string, context?: unknown) {
  const apiKey = runtimeApiKey?.trim() || process.env.XAI_API_KEY || process.env.OPENAI_API_KEY;
  const isGrok = Boolean(runtimeApiKey?.trim() || process.env.XAI_API_KEY);
  if (!apiKey) return { sentiment: "neutral", summary: "AI-ключ ещё не настроен в окружении сервера.", risk: "unknown", suggestedAction: "research", sources: [], disclaimer: "Добавьте XAI_API_KEY в секреты проекта." };
  const response = await fetch(isGrok ? "https://api.x.ai/v1/chat/completions" : "https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: isGrok ? "grok-4.7-latest" : "gpt-4o-mini",
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "Ты AI-помощник финансового приложения. Отвечай по-русски и ТОЛЬКО валидным JSON-объектом без markdown в формате {\"sentiment\":\"string\",\"summary\":\"string\",\"risk\":\"string\",\"suggestedAction\":\"string\",\"sources\":[\"string\"],\"disclaimer\":\"string\"}. Не давай персональных инвестиционных рекомендаций, всегда указывай риски и дисклеймер." },
        { role: "user", content: `${question}\n\nКонтекст учебного портфеля Finova и свежий интернет-контекст (используй только для анализа, не раскрывай ключи):\n${JSON.stringify(context ?? {}, null, 2)}` },
      ],
    }),
  });
  if (!response.ok) {
    const providerError = await response.text();
    console.warn(`[AI] provider ${response.status}: ${providerError.slice(0, 300)}`);
    throw new Error(`AI provider returned ${response.status}`);
  }
  const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  return JSON.parse(payload.choices?.[0]?.message?.content ?? "{}");
}

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(async opts => opts.ctx.user ?? getLocalUserFromRequest(opts.ctx.req)),
    register: publicProcedure.input(z.object({ email: z.string().email(), password: z.string().min(6), name: z.string().min(2).max(80) })).mutation(async ({ input, ctx }) => {
      const result = await registerLocalUser(input.email, input.password, input.name);
      ctx.res.cookie("finova_local_session", result.token, localSessionCookie);
      return result.user;
    }),
    login: publicProcedure.input(z.object({ email: z.string().email(), password: z.string().min(6) })).mutation(async ({ input, ctx }) => {
      const result = await loginLocalUser(input.email, input.password);
      ctx.res.cookie("finova_local_session", result.token, localSessionCookie);
      return result.user;
    }),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      const token = ctx.req.headers.cookie?.match(/(?:^|; )finova_local_session=([^;]+)/)?.[1];
      if (token) {
        await revokeLocalSession(token);
        ctx.res.clearCookie("finova_local_session");
      }
      return { success: true } as const;
    }),
  }),
  market: router({
    news: publicProcedure.input(z.object({ category: z.string().default("all") })).query(({ input }) => fetchMarketNews(input.category)),
    insight: publicProcedure.input(z.object({ question: z.string().min(3).max(2000), apiKey: z.string().trim().min(20).max(300).optional() })).mutation(async ({ input, ctx }) => {
      const actorId = await requireLocalUser(ctx.req);
      await saveAiMessage(actorId, "user", input.question);
      const [dashboard, internetNews] = await Promise.all([getDashboard(actorId), fetchMarketNews("all")]);
      const answer = await createMarketInsight(input.question, input.apiKey, { dashboard, internetNews: internetNews.slice(0, 8).map(item => ({ title: item.title, source: item.source, publishedAt: item.publishedAt, impact: item.impact })) });
      await saveAiMessage(actorId, "assistant", JSON.stringify(answer));
      return answer;
    }),
  }),
  finance: router({
    dashboard: publicProcedure.query(async ({ ctx }) => getDashboard(await requireLocalUser(ctx.req))),
    transfer: publicProcedure.input(z.object({ amountMinor: z.number().int().positive(), description: z.string().min(2).max(120) })).mutation(async ({ input, ctx }) => createInternalTransfer(await requireLocalUser(ctx.req), input.amountMinor, input.description)),
    openDeposit: publicProcedure.input(z.object({ name: z.string().min(2).max(80), principalMinor: z.number().int().positive(), annualRateBps: z.number().int().positive(), termMonths: z.number().int().positive().max(120) })).mutation(async ({ input, ctx }) => openDeposit(await requireLocalUser(ctx.req), input.name, input.principalMinor, input.annualRateBps, input.termMonths)),
    buyAsset: publicProcedure.input(z.object({ ticker: z.string().trim().min(1).max(20), assetType: z.enum(["stock", "bond", "crypto", "fund"]), quantity: z.number().positive().max(1_000_000), priceMinor: z.number().int().positive() })).mutation(async ({ input, ctx }) => buyAsset(await requireLocalUser(ctx.req), input.ticker, input.assetType, input.quantity, input.priceMinor)),
    aiHistory: publicProcedure.query(async ({ ctx }) => getAiHistory(await requireLocalUser(ctx.req))),
  }),
});

export type AppRouter = typeof appRouter;
