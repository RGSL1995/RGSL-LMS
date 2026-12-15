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

async function fetchYahooChartQuote(ticker: string): Promise<LiveQuoteResponse | null> {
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
    const marketTime = meta?.regularMarketTime
      ? new Date(Number(meta.regularMarketTime) * 1000).toISOString()
      : new Date().toISOString();
    return {
      success: true,
      cmp: price,
      previousClose: prevClose,
      symbol: String(meta?.symbol || ticker).replace(/\.(NS|BO)$/i, ""),
      companyName: meta?.longName || meta?.shortName,
      exchange,
      marketTime,
    };
  } catch {
    return null;
  }
}

export async function fetchLiveStockPrice(query: string): Promise<LiveQuoteResponse> {
  const trimmed = query.trim();
  if (!trimmed) return { success: false, error: "Empty security query." };

  const dirMatch = lookupSecurityByIsin(trimmed) || lookupSecurityByNameOrSymbol(trimmed);
  const baseSymbol = (dirMatch?.symbol || trimmed).toUpperCase();

  const candidates = /\.(NS|BO)$/i.test(baseSymbol)
    ? [baseSymbol]
    : [`${baseSymbol}.NS`, `${baseSymbol}.BO`, baseSymbol];

  for (const ticker of candidates) {
    const quote = await fetchYahooChartQuote(ticker);
    if (quote?.success) {
      return {
        ...quote,
        isin: dirMatch?.isin || quote.isin,
        companyName: dirMatch?.companyName || quote.companyName,
      };
    }
  }

  return {
    success: false,
    error: `No live exchange quote found for "${trimmed}". Enter CMP manually.`,
  };
}
