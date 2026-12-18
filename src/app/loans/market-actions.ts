"use server";

import {
  lookupSecurityByIsin,
  lookupSecurityByNameOrSymbol,
  searchSecurities,
  type SecurityRecord,
} from "@/lib/securities-directory";

export type LiveQuoteResponse = {
  success: boolean;
  cmp?: number;
  previousClose?: number;
  symbol?: string;
  isin?: string;
  companyName?: string;
  exchange?: string;
  marketTime?: string;
  error?: string;
};

export async function searchSecuritiesAction(query: string): Promise<SecurityRecord[]> {
  return searchSecurities(query);
}

export async function lookupSecurityDetails(query: string): Promise<{
  found: boolean;
  symbol?: string;
  isin?: string;
  companyName?: string;
  exchange?: string;
}> {
  const byIsin = lookupSecurityByIsin(query);
  if (byIsin) {
    return {
      found: true,
      symbol: byIsin.symbol,
      isin: byIsin.isin,
      companyName: byIsin.companyName,
      exchange: byIsin.exchange || "NSE",
    };
  }
  const byNameOrSymbol = lookupSecurityByNameOrSymbol(query);
  if (byNameOrSymbol) {
    return {
      found: true,
      symbol: byNameOrSymbol.symbol,
      isin: byNameOrSymbol.isin,
      companyName: byNameOrSymbol.companyName,
      exchange: byNameOrSymbol.exchange || "NSE",
    };
  }
  return { found: false };
}

async function fetchYahooChartQuote(ticker: string): Promise<(LiveQuoteResponse & { marketTimeMs: number }) | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=1d`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = await res.json();
    const meta = data?.chart?.result?.[0]?.meta;
    const price = Number(meta?.regularMarketPrice || 0);
    if (!price || price <= 0) return null;
    const prevClose = Number(meta?.chartPreviousClose || meta?.previousClose || 0) || undefined;
    const exchangeName = String(meta?.exchangeName || "").toUpperCase();
    const exchange = exchangeName.includes("BSE") || ticker.endsWith(".BO") ? "BSE" : "NSE";
    const marketTimeMs = meta?.regularMarketTime ? Number(meta.regularMarketTime) * 1000 : 0;
    const marketTime = marketTimeMs ? new Date(marketTimeMs).toISOString() : new Date().toISOString();
    return {
      success: true,
      cmp: price,
      previousClose: prevClose,
      symbol: String(meta?.symbol || ticker).replace(/(-SM)?\.(NS|BO)$/i, ""),
      companyName: meta?.longName || meta?.shortName,
      exchange,
      marketTime,
      marketTimeMs,
    };
  } catch {
    return null;
  }
}

async function searchYahooIndianTickers(query: string): Promise<string[]> {
  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=6&newsCount=0`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      cache: "no-store",
    });
    if (!res.ok) return [];
    const data = await res.json();
    const quotes = Array.isArray(data?.quotes) ? data.quotes : [];
    return quotes
      .map((q: { symbol?: string }) => String(q?.symbol || ""))
      .filter((sym: string) => /\.(NS|BO)$/i.test(sym));
  } catch {
    return [];
  }
}

export async function fetchLiveStockPrice(query: string): Promise<LiveQuoteResponse> {
  const trimmed = query.trim();
  if (!trimmed) return { success: false, error: "Empty security query." };

  const dirMatch = lookupSecurityByIsin(trimmed) || lookupSecurityByNameOrSymbol(trimmed);
  const rawUpper = (dirMatch?.symbol || trimmed).toUpperCase();

  let candidates: string[];
  if (/\.(NS|BO)$/i.test(rawUpper)) {
    const root = rawUpper.replace(/(-SM)?\.(NS|BO)$/i, "");
    candidates = [rawUpper, `${root}.NS`, `${root}-SM.NS`, `${root}.BO`].filter(
      (v, i, a) => a.indexOf(v) === i
    );
  } else if (/^[A-Z0-9&-]+$/.test(rawUpper) && !/^IN[A-Z0-9]{10}$/.test(rawUpper)) {
    // Ticker-like query: check standard NSE, NSE SME (-SM.NS), and BSE (.BO)
    candidates = [`${rawUpper}.NS`, `${rawUpper}-SM.NS`, `${rawUpper}.BO`];
  } else {
    // ISIN or company name not in local directory: resolve via Yahoo Finance search
    candidates = await searchYahooIndianTickers(trimmed);
  }

  const results = (await Promise.all(candidates.map(fetchYahooChartQuote))).filter(
    (q): q is LiveQuoteResponse & { marketTimeMs: number } => Boolean(q?.success && q.cmp && q.cmp > 0)
  );

  if (results.length > 0) {
    // Pick the quote with the most recent market timestamp (avoids stale/migrated tickers like GPECO.NS vs GPECO-SM.NS)
    results.sort((a, b) => b.marketTimeMs - a.marketTimeMs);
    const { marketTimeMs: _ignored, ...best } = results[0];
    return {
      ...best,
      isin: dirMatch?.isin || best.isin,
      companyName: dirMatch?.companyName || best.companyName,
    };
  }

  return {
    success: false,
    error: `No live exchange quote found for "${trimmed}". Enter CMP manually.`,
  };
}
