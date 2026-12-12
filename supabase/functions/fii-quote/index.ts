// Cotação e dividendos de FIIs (B3) para a aba Investimentos do Nexo.
// GET/POST ?tickers=MXRF11,HGLG11  ->  { quotes: [...] }
// Fonte: gráfico público do Yahoo Finance (ticker + ".SA"). Cache de 15 min por instância.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const TTL = 15 * 60 * 1000;
const cache = new Map<string, { at: number; data: unknown }>();

type Quote = {
  ticker: string;
  ok: boolean;
  name?: string;
  price?: number;
  prevClose?: number;
  changePct?: number;
  lastDividend?: number;
  lastDividendDate?: string;
  dividends12m?: number;
  dy12m?: number;
  updatedAt?: string;
  error?: string;
};

async function fetchQuote(ticker: string): Promise<Quote> {
  const hit = cache.get(ticker);
  if (hit && Date.now() - hit.at < TTL) return hit.data as Quote;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}.SA?range=1y&interval=1d&events=div`;
  try {
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; NexoApp/1.0)", Accept: "application/json" } });
    if (!r.ok) return { ticker, ok: false, error: r.status === 404 ? "not_found" : `http_${r.status}` };
    const j = await r.json();
    const res = j?.chart?.result?.[0];
    if (!res?.meta?.regularMarketPrice) return { ticker, ok: false, error: "not_found" };
    const m = res.meta;
    const divs = Object.values(res.events?.dividends ?? {}) as { amount: number; date: number }[];
    divs.sort((a, b) => a.date - b.date);
    const yearAgo = Date.now() / 1000 - 365 * 86400;
    const d12 = divs.filter((d) => d.date >= yearAgo).reduce((s, d) => s + d.amount, 0);
    const last = divs[divs.length - 1];
    const price = m.regularMarketPrice as number;
    // fechamento do pregão anterior (o chartPreviousClose seria de um ano atrás)
    const closes = ((res.indicators?.quote?.[0]?.close ?? []) as (number | null)[]).filter((x): x is number => typeof x === "number");
    const prev = closes.length >= 2 ? closes[closes.length - 2] : undefined;
    const q: Quote = {
      ticker,
      ok: true,
      name: m.longName || m.shortName || ticker,
      price,
      prevClose: prev,
      changePct: prev ? ((price - prev) / prev) * 100 : undefined,
      lastDividend: last ? Math.round(last.amount * 10000) / 10000 : 0,
      lastDividendDate: last ? new Date(last.date * 1000).toISOString().slice(0, 10) : undefined,
      dividends12m: Math.round(d12 * 10000) / 10000,
      dy12m: price ? (d12 / price) * 100 : 0,
      updatedAt: new Date((m.regularMarketTime ?? Date.now() / 1000) * 1000).toISOString(),
    };
    cache.set(ticker, { at: Date.now(), data: q });
    return q;
  } catch (_e) {
    return { ticker, ok: false, error: "fetch_failed" };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let raw = new URL(req.url).searchParams.get("tickers") ?? "";
  if (!raw && req.method === "POST") {
    try { raw = ((await req.json())?.tickers ?? []).join(","); } catch (_e) { /* sem corpo */ }
  }
  const tickers = [...new Set(raw.toUpperCase().split(",").map((t) => t.trim().replace(/\.SA$/, "")).filter((t) => /^[A-Z]{4}\d{1,2}[A-Z]?$/.test(t)))].slice(0, 60);
  if (!tickers.length) return new Response(JSON.stringify({ error: "informe tickers, ex.: MXRF11" }), { status: 400, headers: { ...CORS, "Content-Type": "application/json" } });
  const quotes: Quote[] = [];
  for (let i = 0; i < tickers.length; i += 8) quotes.push(...(await Promise.all(tickers.slice(i, i + 8).map(fetchQuote))));
  return new Response(JSON.stringify({ quotes }), { headers: { ...CORS, "Content-Type": "application/json" } });
});
