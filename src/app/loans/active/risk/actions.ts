"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isLasFacility } from "@/lib/loan-facility";
import { fetchLiveStockPrice } from "@/app/loans/market-actions";
import type { LASSecurityItem } from "@/app/loans/las-types";
import { lookupSecurityByIsin, lookupSecurityByNameOrSymbol } from "@/lib/securities-directory";
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";

export type LASRiskStatus = "critical" | "margin_call" | "watch" | "healthy" | "no_exposure";

export type LASRiskSecurity = {
  collateralId: string;
  name: string;
  assetClass: string;
  scripCode: string;
  isin: string;
  symbol: string;
  exchange: string;
  quantity: number;
  avg6mAvg: number | null;
  cmp: number;
  previousCmp: number | null;
  marketValue: number;
  securityCover: number;
  pledgor: string;
  observedAt: string | null;
  stale: boolean;
};

export type LASRiskLoan = {
  id: string;
  loanCode: string;
  applicationCode: string;
  borrower: string;
  outstanding: number;
  collateralValue: number;
  cashShortfall: number;
  coverage: number;
  ltv: number;
  status: LASRiskStatus;
  stalePrices: number;
  securities: LASRiskSecurity[];
  lastObservedAt: string | null;
};

export type ManualLASPledgeItem = {
  id: string;
  pledgorName: string;
  securityName: string;
  assetClass?: string;
  isin: string;
  symbol: string;
  scripCode?: string;
  exchange?: string;
  avg6mAvg?: number | null;
  sharesPledged: number;
  priceAtDisbursement: number;
  currentPrice: number;
};

// MANUAL LAS RISK POSITION DATA STRUCTURE
export type ManualLASPosition = {
  id: string;
  borrowerName: string;
  loanCode: string;
  securityName: string;
  assetClass?: string;
  isin: string;
  symbol: string;
  scripCode?: string;
  exchange: string;
  avg6mAvg?: number | null;
  sharesPledged: number;
  priceAtDisbursement: number;
  currentPrice: number;
  disbursementDate: string; // YYYY-MM-DD
  maturityDate: string; // YYYY-MM-DD
  outstandingAmount: number;
  disbursedAmount: number;
  requiredCover: number; // e.g. 2.00 representing 2.00x
  pledgorName: string;
  pledgedHoldings: ManualLASPledgeItem[];
  remarks: string;
  lastPriceUpdatedAt: string | null;

  // Computed Financial Metrics
  disbursementValue: number; // sharesPledged * priceAtDisbursement
  initialCover: number; // disbursementValue / original disbursed amount
  currentMarketValue: number; // sharesPledged * currentPrice
  priceFallPercent: number; // ((currentPrice - priceAtDisbursement) / priceAtDisbursement) * 100
  currentSecurityCover: number; // currentMarketValue / outstandingAmount
  securityRequired: number; // outstandingAmount * requiredCover
  shortfallAmount: number; // max(0, securityRequired - currentMarketValue)
  cashShortfall: number; // repayment required to bring LTV back within the agreed limit
  topUpSharesRequired: number; // shortfallAmount / currentPrice
  status: LASRiskStatus;
};

export type ManualLASPositionInput = {
  borrowerName: string;
  loanCode?: string;
  securityName: string;
  assetClass?: string;
  isin?: string;
  symbol?: string;
  scripCode?: string;
  exchange?: string;
  avg6mAvg?: number | null;
  sharesPledged: number;
  priceAtDisbursement: number;
  currentPrice: number;
  disbursementDate: string;
  maturityDate?: string;
  outstandingAmount: number;
  disbursedAmount: number;
  requiredCover: number;
  pledgorName?: string;
  pledgedHoldings?: ManualLASPledgeItem[];
  remarks?: string;
};

// Fallback JSON file path for reliable persistence
const LOCAL_STORE_PATH = path.join(process.cwd(), "lib", "data", "manual-las-positions.json");

function resolveManualExchange(exchange?: string | null, symbol?: string | null, isin?: string | null): string {
  const normalized = (exchange || "").trim().toUpperCase();
  if (normalized === "OTHER") return "Other";
  if (normalized.includes("NSE") && normalized.includes("BSE")) return "Other";
  if (normalized.includes("BSE")) return "BSE";
  if (normalized.includes("NSE")) return "NSE";
  const ticker = (symbol || "").trim().toUpperCase();
  if (ticker.endsWith(".BO")) return "BSE";
  if (ticker.endsWith(".NS")) return "NSE";
  if (lookupSecurityByIsin(isin || "") || lookupSecurityByNameOrSymbol(ticker)) return "NSE";
  return "NSE";
}

function readLocalStore(): any[] {
  try {
    if (fs.existsSync(LOCAL_STORE_PATH)) {
      const content = fs.readFileSync(LOCAL_STORE_PATH, "utf8");
      const rows = JSON.parse(content);
      if (!Array.isArray(rows)) return [];
      return rows.map((row) => {
        const hasOutstandingAmount = row.outstandingAmount !== undefined || row.outstanding_amount !== undefined;
        if (hasOutstandingAmount) return row;
        const legacyOutstanding = Number(row.disbursed_amount ?? row.disbursedAmount ?? 0);
        return {
          ...row,
          outstanding_amount: legacyOutstanding,
          disbursed_amount: Number(row.original_disbursed_amount ?? row.originalDisbursedAmount ?? 0),
        };
      });
    }
  } catch (err) {
    console.error("Failed to read local LAS store:", err);
  }
  return [];
}

function writeLocalStore(positions: any[]) {
  try {
    const dir = path.dirname(LOCAL_STORE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(LOCAL_STORE_PATH, JSON.stringify(positions, null, 2), "utf8");
  } catch (err) {
    console.error("Failed to write local LAS store:", err);
  }
}

function getManualPledgeHoldings(raw: any): ManualLASPledgeItem[] {
  const saved = raw.pledgedHoldings ?? raw.pledged_holdings;
  if (Array.isArray(saved) && saved.length) {
    return saved.map((item: any, index: number) => ({
      id: String(item.id || `holding_${index + 1}`),
      pledgorName: String(item.pledgorName ?? item.pledgor_name ?? "—"),
      securityName: String(item.securityName ?? item.security_name ?? "Equity Shares"),
      assetClass: String(item.assetClass ?? item.asset_class ?? "Equity Shares"),
      isin: String(item.isin || ""),
      symbol: String(item.symbol || ""),
      scripCode: String(item.scripCode ?? item.scrip_code ?? item.symbol ?? ""),
      exchange: resolveManualExchange(item.exchange || item.market, item.symbol, item.isin),
      avg6mAvg: item.avg6mAvg == null && item.avg_6m_avg == null ? null : Number(item.avg6mAvg ?? item.avg_6m_avg),
      sharesPledged: Number(item.sharesPledged ?? item.shares_pledged ?? 0),
      priceAtDisbursement: Number(item.priceAtDisbursement ?? item.price_at_disbursement ?? 0),
      currentPrice: Number(item.currentPrice ?? item.current_price ?? item.priceAtDisbursement ?? item.price_at_disbursement ?? 0),
    }));
  }
  return [{
    id: "holding_1",
    pledgorName: String(raw.pledgorName ?? raw.pledgor_name ?? "—"),
    securityName: String(raw.securityName ?? raw.security_name ?? "Equity Shares"),
    assetClass: String(raw.assetClass ?? raw.asset_class ?? "Equity Shares"),
    isin: String(raw.isin || ""),
    symbol: String(raw.symbol || ""),
    scripCode: String(raw.scripCode ?? raw.scrip_code ?? raw.symbol ?? ""),
    exchange: resolveManualExchange(raw.exchange || raw.market, raw.symbol, raw.isin),
    avg6mAvg: raw.avg6mAvg == null && raw.avg_6m_avg == null ? null : Number(raw.avg6mAvg ?? raw.avg_6m_avg),
    sharesPledged: Number(raw.sharesPledged ?? raw.shares_pledged ?? 0),
    priceAtDisbursement: Number(raw.priceAtDisbursement ?? raw.price_at_disbursement ?? 0),
    currentPrice: Number(raw.currentPrice ?? raw.current_price ?? raw.priceAtDisbursement ?? raw.price_at_disbursement ?? 0),
  }];
}

function computeManualPositionMetrics(raw: any): ManualLASPosition {
  const pledgedHoldings = getManualPledgeHoldings(raw);
  const sharesPledged = pledgedHoldings.reduce((sum, holding) => sum + holding.sharesPledged, 0);
  const disbursementValue = pledgedHoldings.reduce((sum, holding) => sum + holding.sharesPledged * holding.priceAtDisbursement, 0);
  const currentMarketValue = pledgedHoldings.reduce((sum, holding) => sum + holding.sharesPledged * holding.currentPrice, 0);
  const priceAtDisbursement = sharesPledged > 0 ? disbursementValue / sharesPledged : 0;
  const currentPrice = sharesPledged > 0 ? currentMarketValue / sharesPledged : Number(raw.currentPrice ?? raw.current_price ?? priceAtDisbursement ?? 0);
  const hasOutstandingAmount = raw.outstandingAmount !== undefined || raw.outstanding_amount !== undefined;
  const outstandingAmount = Number(raw.outstandingAmount ?? raw.outstanding_amount ?? raw.disbursedAmount ?? raw.disbursed_amount ?? 0);
  const disbursedAmount = hasOutstandingAmount
    ? Number(raw.disbursedAmount ?? raw.disbursed_amount ?? 0)
    : Number(raw.originalDisbursedAmount ?? raw.original_disbursed_amount ?? 0);
  const configuredCover = Number(raw.requiredCover ?? raw.required_cover ?? 3.5);
  const requiredCover = configuredCover > 0 ? configuredCover : 3.5;

  const initialCover = disbursedAmount > 0 ? disbursementValue / disbursedAmount : 0;

  const priceFallPercent =
    priceAtDisbursement > 0 ? ((currentPrice - priceAtDisbursement) / priceAtDisbursement) * 100 : 0;

  const currentSecurityCover = outstandingAmount > 0 ? currentMarketValue / outstandingAmount : 0;
  const securityRequired = outstandingAmount * requiredCover;
  const shortfallAmount = Math.max(0, securityRequired - currentMarketValue);
  const cashShortfall = Math.max(0, outstandingAmount - (requiredCover > 0 ? currentMarketValue / requiredCover : 0));
  const topUpSharesRequired = currentPrice > 0 ? Math.ceil(shortfallAmount / currentPrice) : 0;

  let status: LASRiskStatus = "healthy";
  if (outstandingAmount <= 0) {
    status = "no_exposure";
  } else if (currentSecurityCover <= 1.5 || priceFallPercent <= -35) {
    status = "critical";
  } else if (currentSecurityCover <= 1.75 || priceFallPercent <= -25) {
    status = "margin_call";
  } else if (currentSecurityCover < requiredCover || priceFallPercent <= -15) {
    status = "watch";
  } else {
    status = "healthy";
  }

  return {
    id: String(raw.id || `pos_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
    borrowerName: String(raw.borrowerName ?? raw.borrower_name ?? "Borrower"),
    loanCode: String(raw.loanCode ?? raw.loan_code ?? ""),
    securityName: pledgedHoldings.length > 1 ? `${pledgedHoldings.length} pledged securities` : pledgedHoldings[0]?.securityName || String(raw.securityName ?? raw.security_name ?? "Equity Shares"),
    assetClass: pledgedHoldings.length > 1 ? "Multiple" : pledgedHoldings[0]?.assetClass || String(raw.assetClass ?? raw.asset_class ?? "Equity Shares"),
    isin: pledgedHoldings.length > 1 ? "" : pledgedHoldings[0]?.isin || String(raw.isin || ""),
    symbol: pledgedHoldings.length > 1 ? "" : pledgedHoldings[0]?.symbol || String(raw.symbol || ""),
    scripCode: pledgedHoldings.length > 1 ? "" : pledgedHoldings[0]?.scripCode || String(raw.scripCode ?? raw.scrip_code ?? raw.symbol ?? ""),
    exchange: pledgedHoldings.length > 1 ? "" : pledgedHoldings[0]?.exchange || String(raw.exchange || ""),
    avg6mAvg: pledgedHoldings.length > 1 ? null : pledgedHoldings[0]?.avg6mAvg ?? null,
    sharesPledged,
    priceAtDisbursement,
    currentPrice,
    disbursementDate: String(raw.disbursementDate ?? raw.disbursement_date ?? new Date().toISOString().split("T")[0]),
    maturityDate: String(raw.maturityDate ?? raw.maturity_date ?? ""),
    outstandingAmount,
    disbursedAmount,
    requiredCover,
    pledgorName: [...new Set(pledgedHoldings.map((holding) => holding.pledgorName).filter((name) => name && name !== "—"))].join(", ") || String(raw.pledgorName ?? raw.pledgor_name ?? "—"),
    pledgedHoldings,
    remarks: String(raw.remarks || ""),
    lastPriceUpdatedAt: raw.lastPriceUpdatedAt ?? raw.last_price_updated_at ?? null,
    disbursementValue,
    initialCover,
    currentMarketValue,
    priceFallPercent,
    currentSecurityCover,
    securityRequired,
    shortfallAmount,
    cashShortfall,
    topUpSharesRequired,
    status,
  };
}

/**
 * Fetch all manual LAS risk positions.
 */
export async function getManualLASPositions(): Promise<{ positions: ManualLASPosition[]; error?: string }> {
  try {
    const supabase = await createClient();

    // 1. Try DB table manual_las_risk_positions
    try {
      const { data, error } = await supabase
        .from("manual_las_risk_positions")
        .select("*")
        .order("created_at", { ascending: false });

      if (error && error.code === "42501") {
        const localData = readLocalStore();
        return {
          positions: localData.map(computeManualPositionMetrics),
          error: "Supabase permission denied for manual_las_risk_positions. Run GRANT ALL ON TABLE public.manual_las_risk_positions TO anon, authenticated; in Supabase SQL Editor.",
        };
      }

      if (!error && Array.isArray(data) && data.length > 0) {
        // Keep legacy/local positions that have not yet been migrated to the
        // database. A non-empty DB result must not hide those records.
        const localData = readLocalStore();
        const mergedById = new Map<string, any>();
        for (const row of [...data, ...localData]) {
          const id = String(row.id || "");
          if (id && !mergedById.has(id)) mergedById.set(id, row);
        }
        const merged = [...mergedById.values()];
        const positions = merged.map(computeManualPositionMetrics);
        writeLocalStore(merged);
        return { positions };
      }
    } catch {
      // Table may not exist yet
    }

    // 2. Read from persistent local file
    const localData = readLocalStore();
    if (localData && localData.length > 0) {
      const positions = localData.map(computeManualPositionMetrics);
      return { positions };
    }

    return { positions: [] };
  } catch (err: any) {
    console.error("getManualLASPositions error:", err);
    return { positions: [], error: err.message };
  }
}

/**
 * Add a new manual LAS position.
 */
export async function addManualLASPositionAction(
  input: ManualLASPositionInput
): Promise<{ success: boolean; position?: ManualLASPosition; error?: string }> {
  try {
    const supabase = await createClient();
    const newId = randomUUID();
    const now = new Date().toISOString();
    const pledgedHoldings = input.pledgedHoldings?.length ? input.pledgedHoldings : [{
      id: `holding_${Date.now()}`,
      pledgorName: input.pledgorName || "—",
      securityName: input.securityName,
      assetClass: input.assetClass || "Equity Shares",
      isin: input.isin || "",
      symbol: input.symbol || "",
      scripCode: input.scripCode || input.symbol || "",
      exchange: input.exchange || "",
      avg6mAvg: input.avg6mAvg ?? null,
      sharesPledged: Number(input.sharesPledged) || 0,
      priceAtDisbursement: Number(input.priceAtDisbursement) || 0,
      currentPrice: Number(input.currentPrice) || Number(input.priceAtDisbursement) || 0,
    }];

    const record = {
      id: newId,
      borrower_name: input.borrowerName,
      loan_code: input.loanCode || "",
      security_name: input.securityName,
      isin: input.isin || "",
      symbol: input.symbol || "",
      shares_pledged: Number(input.sharesPledged) || 0,
      price_at_disbursement: Number(input.priceAtDisbursement) || 0,
      current_price: Number(input.currentPrice) || Number(input.priceAtDisbursement) || 0,
      disbursement_date: input.disbursementDate,
      maturity_date: input.maturityDate || null,
      outstanding_amount: Number(input.outstandingAmount) || 0,
      disbursed_amount: Number(input.disbursedAmount) || 0,
      required_cover: Number(input.requiredCover) || 3.5,
      pledgor_name: input.pledgorName || "—",
      pledged_holdings: pledgedHoldings,
      remarks: input.remarks || "",
      last_price_updated_at: now,
      created_at: now,
      updated_at: now,
    };

    // Save to DB if table exists
    const { error: insertError } = await supabase.from("manual_las_risk_positions").insert(record);
    if (insertError) {
      if (insertError.code === "42501" || /permission denied/i.test(insertError.message)) {
        return {
          success: false,
          error: "Supabase permission denied for manual_las_risk_positions. Run GRANT ALL ON TABLE public.manual_las_risk_positions TO anon, authenticated; in Supabase SQL Editor.",
        };
      }
      if (/maturity_date/i.test(insertError.message)) {
        return { success: false, error: "Apply migration 0055 to save LAS maturity dates." };
      }
      if (/outstanding_amount/i.test(insertError.message)) {
        return { success: false, error: "Apply migration 0051 to store outstanding and disbursed amounts separately." };
      }
      if (/pledged_holdings/i.test(insertError.message)) {
        if (pledgedHoldings.length > 1) return { success: false, error: "Apply migration 0050 before saving multiple pledgors and securities." };
        const { pledged_holdings: _pledgedHoldings, ...legacyRecord } = record;
        const { error: legacyInsertError } = await supabase.from("manual_las_risk_positions").insert(legacyRecord);
        if (legacyInsertError && legacyInsertError.code !== "42P01" && !/schema cache/i.test(legacyInsertError.message)) {
          return { success: false, error: legacyInsertError.message };
        }
      } else if (insertError.code !== "42P01" && !/schema cache/i.test(insertError.message)) {
        return { success: false, error: insertError.message };
      }
    }

    // Update local persistent store
    const local = readLocalStore();
    const updated = [record, ...local.filter((r) => r.id !== newId)];
    writeLocalStore(updated);

    revalidatePath("/loans/active/risk");
    return { success: true, position: computeManualPositionMetrics(record) };
  } catch (err: any) {
    console.error("addManualLASPositionAction error:", err);
    return { success: false, error: err.message || "Failed to add manual position." };
  }
}

function isSameSecurity(
  a: { isin?: string | null; symbol?: string | null; security_name?: string | null; securityName?: string | null },
  b: { isin?: string | null; symbol?: string | null; security_name?: string | null; securityName?: string | null }
): boolean {
  const isinA = (a.isin || "").trim().toUpperCase();
  const isinB = (b.isin || "").trim().toUpperCase();
  if (isinA && isinB && isinA === isinB) return true;

  const symA = (a.symbol || "").trim().toUpperCase();
  const symB = (b.symbol || "").trim().toUpperCase();
  if (symA && symB && symA === symB) return true;

  const nameA = (a.security_name || a.securityName || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const nameB = (b.security_name || b.securityName || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  if (nameA && nameB && nameA.length > 3 && (nameA === nameB || nameA.includes(nameB) || nameB.includes(nameA))) {
    return true;
  }
  return false;
}

/**
 * Update an existing manual LAS position.
 * If currentPrice is updated, automatically synchronizes CMP across all other positions with the same security.
 */
export async function updateManualLASPositionAction(
  id: string,
  input: Partial<ManualLASPositionInput>
): Promise<{ success: boolean; position?: ManualLASPosition; error?: string }> {
  try {
    const supabase = await createClient();
    const now = new Date().toISOString();

    const local = readLocalStore();
    const existingIndex = local.findIndex((r) => r.id === id);
    const existing = existingIndex >= 0 ? local[existingIndex] : {};

    const pledgedHoldings = input.pledgedHoldings?.length
      ? input.pledgedHoldings
      : getManualPledgeHoldings(existing).map((holding, index) => index === 0 ? {
          ...holding,
          pledgorName: input.pledgorName ?? holding.pledgorName,
          securityName: input.securityName ?? holding.securityName,
          assetClass: input.assetClass ?? holding.assetClass,
          isin: input.isin ?? holding.isin,
          symbol: input.symbol ?? holding.symbol,
          scripCode: input.scripCode ?? holding.scripCode,
          exchange: input.exchange ?? holding.exchange,
          avg6mAvg: input.avg6mAvg ?? holding.avg6mAvg,
          sharesPledged: input.sharesPledged !== undefined ? Number(input.sharesPledged) : holding.sharesPledged,
          priceAtDisbursement: input.priceAtDisbursement !== undefined ? Number(input.priceAtDisbursement) : holding.priceAtDisbursement,
          currentPrice: input.currentPrice !== undefined ? Number(input.currentPrice) : holding.currentPrice,
        } : holding);
    const updatedRecord = {
      ...existing,
      id,
      borrower_name: input.borrowerName ?? existing.borrower_name ?? existing.borrowerName,
      loan_code: input.loanCode ?? existing.loan_code ?? existing.loanCode ?? "",
      security_name: pledgedHoldings.length > 1 ? `${pledgedHoldings.length} pledged securities` : pledgedHoldings[0]?.securityName,
      isin: pledgedHoldings.length > 1 ? "" : pledgedHoldings[0]?.isin,
      symbol: pledgedHoldings.length > 1 ? "" : pledgedHoldings[0]?.symbol,
      shares_pledged: pledgedHoldings.reduce((sum, holding) => sum + Number(holding.sharesPledged || 0), 0),
      price_at_disbursement: pledgedHoldings.reduce((sum, holding) => sum + Number(holding.sharesPledged || 0) * Number(holding.priceAtDisbursement || 0), 0) / Math.max(1, pledgedHoldings.reduce((sum, holding) => sum + Number(holding.sharesPledged || 0), 0)),
      current_price: pledgedHoldings.reduce((sum, holding) => sum + Number(holding.sharesPledged || 0) * Number(holding.currentPrice || 0), 0) / Math.max(1, pledgedHoldings.reduce((sum, holding) => sum + Number(holding.sharesPledged || 0), 0)),
      disbursement_date: input.disbursementDate ?? existing.disbursement_date ?? existing.disbursementDate,
      maturity_date: input.maturityDate !== undefined
        ? input.maturityDate || null
        : existing.maturity_date ?? existing.maturityDate ?? null,
      outstanding_amount: input.outstandingAmount !== undefined ? Number(input.outstandingAmount) : (existing.outstanding_amount ?? existing.outstandingAmount ?? existing.disbursed_amount ?? existing.disbursedAmount ?? 0),
      disbursed_amount: input.disbursedAmount !== undefined ? Number(input.disbursedAmount) : (existing.disbursed_amount ?? existing.disbursedAmount ?? 0),
      required_cover: input.requiredCover !== undefined ? Number(input.requiredCover) : (existing.required_cover ?? existing.requiredCover),
      pledgor_name: [...new Set(pledgedHoldings.map((holding) => holding.pledgorName).filter(Boolean))].join(", "),
      pledged_holdings: pledgedHoldings,
      remarks: input.remarks ?? existing.remarks,
      last_price_updated_at: input.currentPrice !== undefined ? now : (existing.last_price_updated_at ?? existing.lastPriceUpdatedAt),
      updated_at: now,
    };

    // Update in DB if table exists
    try {
      const { error: updateError } = await supabase.from("manual_las_risk_positions").upsert(updatedRecord);
      if (updateError && /maturity_date/i.test(updateError.message)) {
        return { success: false, error: "Apply migration 0055 to save LAS maturity dates." };
      }
      if (updateError && /outstanding_amount/i.test(updateError.message)) {
        return { success: false, error: "Apply migration 0051 to store outstanding and disbursed amounts separately." };
      }
      if (updateError && /pledged_holdings/i.test(updateError.message) && pledgedHoldings.length > 1) {
        return { success: false, error: "Apply migration 0050 before saving multiple pledgors and securities." };
      }
      if (updateError && /pledged_holdings/i.test(updateError.message)) {
        const { pledged_holdings: _pledgedHoldings, ...legacyRecord } = updatedRecord;
        await supabase.from("manual_las_risk_positions").upsert(legacyRecord);
      }
    } catch {
      // ignore
    }

    if (existingIndex >= 0) {
      local[existingIndex] = updatedRecord;
    } else {
      local.unshift(updatedRecord);
    }

    // Synchronize currentPrice across all other positions with the same security
    if (input.currentPrice !== undefined && Number(input.currentPrice) > 0) {
      const newPrice = Number(input.currentPrice);
      for (let i = 0; i < local.length; i++) {
        if (local[i].id !== id && isSameSecurity(local[i], updatedRecord)) {
          local[i].current_price = newPrice;
          local[i].last_price_updated_at = now;
          if (updatedRecord.symbol && !local[i].symbol) local[i].symbol = updatedRecord.symbol;
          if (updatedRecord.isin && !local[i].isin) local[i].isin = updatedRecord.isin;
          try {
            await supabase.from("manual_las_risk_positions").upsert(local[i]);
          } catch {
            // ignore
          }
        }
      }
    }

    writeLocalStore(local);

    revalidatePath("/loans/active/risk");
    return { success: true, position: computeManualPositionMetrics(updatedRecord) };
  } catch (err: any) {
    console.error("updateManualLASPositionAction error:", err);
    return { success: false, error: err.message || "Failed to update manual position." };
  }
}

/**
 * Delete a manual LAS position.
 */
export async function deleteManualLASPositionAction(
  id: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createClient();
    try {
      await supabase.from("manual_las_risk_positions").delete().eq("id", id);
    } catch {
      // ignore
    }

    const local = readLocalStore();
    const updated = local.filter((r) => r.id !== id);
    writeLocalStore(updated);

    revalidatePath("/loans/active/risk");
    return { success: true };
  } catch (err: any) {
    console.error("deleteManualLASPositionAction error:", err);
    return { success: false, error: err.message || "Failed to delete position." };
  }
}

/**
 * Refresh live market prices for all manual positions.
 * Ensures that identical securities share the exact same live CMP across the entire portfolio.
 */
export async function refreshManualLASPricesAction(): Promise<{
  success: boolean;
  updatedCount?: number;
  failedCount?: number;
  error?: string;
}> {
  try {
    const { positions } = await getManualLASPositions();
    if (!positions.length) return { success: true, updatedCount: 0, failedCount: 0 };

    let updatedCount = 0;
    let failedCount = 0;

    // Map to cache live quotes per unique security key
    const quoteCache = new Map<string, { cmp: number; symbol?: string; isin?: string; exchange?: string }>();

    for (const pos of positions) {
      let positionUpdated = false;
      const refreshedHoldings = [] as ManualLASPledgeItem[];
      for (const holding of pos.pledgedHoldings) {
        const cacheKey = (holding.isin || holding.symbol || holding.securityName || "").trim().toUpperCase();
        let quoteData = quoteCache.get(cacheKey);

        if (!quoteData) {
          const symbol = holding.symbol.trim().toUpperCase();
          const expectedSymbol = symbol.replace(/\.NS$|\.BO$|-SM$/g, "");
          const queries = [
            symbol ? (/\.(NS|BO)$/.test(symbol) ? symbol : `${symbol}.NS`) : "",
            holding.isin,
            holding.securityName,
          ].filter((query, index, all) => query && all.indexOf(query) === index);

          for (const query of queries) {
            const quote = await fetchLiveStockPrice(query);
            if (!quote.success || !quote.cmp || quote.cmp <= 0) continue;
            const returnedSymbol = (quote.symbol || "").trim().toUpperCase().replace(/\.NS$|\.BO$|-SM$/g, "");
            if (expectedSymbol && returnedSymbol && returnedSymbol !== expectedSymbol) continue;
            quoteData = { cmp: Number(quote.cmp), symbol: quote.symbol || holding.symbol, isin: quote.isin || holding.isin, exchange: quote.exchange };
            quoteCache.set(cacheKey, quoteData);
            if (holding.symbol) quoteCache.set(holding.symbol.trim().toUpperCase(), quoteData);
            if (holding.isin) quoteCache.set(holding.isin.trim().toUpperCase(), quoteData);
            break;
          }
        }

        if (quoteData && quoteData.cmp > 0) {
          refreshedHoldings.push({ ...holding, currentPrice: quoteData.cmp, symbol: quoteData.symbol || holding.symbol, isin: quoteData.isin || holding.isin, exchange: quoteData.exchange || holding.exchange });
          updatedCount++;
          positionUpdated = true;
        } else {
          refreshedHoldings.push(holding);
          failedCount++;
        }
      }

      if (positionUpdated) {
        const totalShares = refreshedHoldings.reduce((sum, holding) => sum + holding.sharesPledged, 0);
        const weightedCmp = totalShares > 0 ? refreshedHoldings.reduce((sum, holding) => sum + holding.sharesPledged * holding.currentPrice, 0) / totalShares : pos.currentPrice;
        await updateManualLASPositionAction(pos.id, { pledgedHoldings: refreshedHoldings, currentPrice: weightedCmp });
      }
    }

    revalidatePath("/loans/active/risk");
    return { success: true, updatedCount, failedCount };
  } catch (err: any) {
    console.error("refreshManualLASPricesAction error:", err);
    return { success: false, error: err.message || "Failed to refresh market prices." };
  }
}

// ---------------- EXISTING AUTOMATED LOAN PORTFOLIO CODE ----------------

type CollateralRow = {
  id: string;
  loan_application_id: string;
  collateral_type: string;
  address: string | null;
  estimated_value: number | string | null;
  details: string | null;
};

type ParsedSecurity = LASSecurityItem & { market_price_updated_at?: string; symbol?: string };
type LatestSnapshot = {
  collateral_id: string;
  cmp: number;
  symbol: string | null;
  previous_cmp: number | null;
  market_value: number;
  observed_at: string;
  price_observed_at: string | null;
  price_is_stale: boolean;
  quote_source: string;
};

function readSecurity(row: CollateralRow): ParsedSecurity | null {
  if (row.collateral_type !== "Equity Shares") return null;
  if (row.details) {
    try {
      const value = JSON.parse(row.details) as Partial<ParsedSecurity>;
      if (value && typeof value === "object" && value.security_name) {
        return {
          id: String(value.id || row.id),
          security_name: String(value.security_name),
          isin: String(value.isin || ""),
          quantity: Number(value.quantity || 0),
          cmp: Number(value.cmp || 0),
          market_value: Number(value.market_value || row.estimated_value || 0),
          security_cover: Number(value.security_cover || 0),
          loan_value: Number(value.loan_value || 0),
          pledgor_name: String(value.pledgor_name || "—"),
          asset_class: String(value.asset_class || "Equity Shares"),
          scrip_code: String(value.scrip_code || value.symbol || ""),
          exchange: String(value.exchange || ""),
          avg_6m_avg: value.avg_6m_avg == null ? null : Number(value.avg_6m_avg),
          market_price_updated_at: value.market_price_updated_at,
        };
      }
    } catch {
      // Older collateral records
    }
  }

  const address = row.address || "Pledged equity shares";
  const isin = address.match(/ISIN:\s*([A-Z0-9]+)/i)?.[1] || "";
  const name = address.replace(/\s*\(ISIN:.*\)$/i, "");
  const value = Number(row.estimated_value || 0);
  return {
    id: row.id,
    security_name: name || "Pledged equity shares",
    isin,
    quantity: 1,
    cmp: value,
    market_value: value,
    security_cover: 0,
    loan_value: 0,
    pledgor_name: "—",
    asset_class: "Equity Shares",
    scrip_code: "",
    exchange: "",
    avg_6m_avg: null,
  };
}

function riskStatus(coverage: number, outstanding: number): LASRiskStatus {
  if (outstanding <= 0) return "no_exposure";
  if (coverage <= 1.75) return "critical";
  if (coverage <= 2) return "margin_call";
  if (coverage < 2.5) return "watch";
  return "healthy";
}

function displayBorrower(value: unknown): string {
  if (!value || typeof value !== "object") return "—";
  const relation = Array.isArray(value) ? value[0] : value;
  if (!relation || typeof relation !== "object") return "—";
  const row = relation as Record<string, unknown>;
  const profile = (v: unknown) => (Array.isArray(v) ? v[0] : v) as Record<string, unknown> | null;
  return String(
    profile(row.individual_profiles)?.full_name ||
    profile(row.corporate_profiles)?.legal_name ||
    profile(row.other_profiles)?.entity_name ||
    row.borrower_code || "—"
  );
}

export async function getLASRiskDashboard(): Promise<{ loans: LASRiskLoan[]; error?: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { loans: [] };

  const { data: loans, error: loansError } = await supabase
    .from("loans")
    .select("id, loan_code, sanctioned_amount, borrower_id, loan_application_id, borrowers ( borrower_code, individual_profiles ( full_name ), corporate_profiles ( legal_name ), other_profiles ( entity_name ) )")
    .eq("status", "active")
    .not("loan_application_id", "is", null)
    .order("created_at", { ascending: false });
  if (loansError) {
    if (loansError.code === "42P01" || /schema cache/i.test(loansError.message)) return { loans: [] };
    return { loans: [], error: loansError.message };
  }
  if (!loans?.length) return { loans: [] };

  const loanIds = loans.map((loan: any) => loan.id);
  const appIds = [...new Set(loans.map((loan: any) => loan.loan_application_id).filter(Boolean))] as string[];
  const [appsRes, disbursementsRes, collateralRes] = await Promise.all([
    supabase.from("loan_applications").select("id, application_code, facility_type, sub_facility_type").in("id", appIds),
    supabase.from("loan_disbursements").select("loan_id, amount").in("loan_id", loanIds),
    supabase.from("loan_collaterals").select("id, loan_application_id, collateral_type, address, estimated_value, details").in("loan_application_id", appIds),
  ]);

  if (collateralRes.error) return { loans: [], error: collateralRes.error.message };
  if (appsRes.error || disbursementsRes.error) {
    return { loans: [], error: appsRes.error?.message || disbursementsRes.error?.message };
  }
  const apps = new Map(((appsRes.data || []) as any[]).map((row) => [row.id, row]));
  const disbursed = new Map<string, number>();
  const repaid = new Map<string, number>();
  const repaidByApplication = new Map<string, number>();
  for (const row of (disbursementsRes.data || []) as any[]) disbursed.set(row.loan_id, (disbursed.get(row.loan_id) || 0) + Number(row.amount || 0));
  const repaymentsByApplication = await supabase
    .from("loan_repayments")
    .select("loan_application_id, amount")
    .in("loan_application_id", appIds);
  if (!repaymentsByApplication.error) {
    for (const row of (repaymentsByApplication.data || []) as any[]) {
      repaidByApplication.set(row.loan_application_id, (repaidByApplication.get(row.loan_application_id) || 0) + Number(row.amount || 0));
    }
  } else {
    const repaymentsByLoan = await supabase
      .from("loan_repayments")
      .select("loan_id, amount")
      .in("loan_id", loanIds);
    if (!repaymentsByLoan.error) {
      for (const row of (repaymentsByLoan.data || []) as any[]) repaid.set(row.loan_id, (repaid.get(row.loan_id) || 0) + Number(row.amount || 0));
    }
  }
  const collateralsByApp = new Map<string, CollateralRow[]>();
  for (const row of (collateralRes.data || []) as CollateralRow[]) {
    const group = collateralsByApp.get(row.loan_application_id) || [];
    group.push(row);
    collateralsByApp.set(row.loan_application_id, group);
  }

  const collateralIds = ((collateralRes.data || []) as any[]).map((row) => row.id);
  let snapshots: LatestSnapshot[] = [];
  if (collateralIds.length) {
    const { data } = await supabase
      .from("las_risk_snapshots")
      .select("collateral_id, cmp, previous_cmp, symbol, market_value, observed_at, price_observed_at, price_is_stale, quote_source")
      .in("collateral_id", collateralIds)
      .order("observed_at", { ascending: false });
    snapshots = (data || []) as LatestSnapshot[];
  }
  const latestByCollateral = new Map<string, LatestSnapshot>();
  for (const row of snapshots) if (!latestByCollateral.has(row.collateral_id)) latestByCollateral.set(row.collateral_id, row);

  const result: LASRiskLoan[] = [];
  for (const loan of loans as any[]) {
    const appId = loan.loan_application_id as string;
    const app = apps.get(appId);
    const collateralRows = (collateralsByApp.get(appId) || []).filter((row) => readSecurity(row));
    if (!app || !isLasFacility(app.facility_type, app.sub_facility_type) || collateralRows.length === 0) continue;

    const securities = collateralRows.map((row): LASRiskSecurity => {
      const parsed = readSecurity(row)!;
      const snapshot = latestByCollateral.get(row.id);
      const observedAt = snapshot?.price_observed_at || parsed.market_price_updated_at || null;
      const cmp = Number(snapshot?.cmp ?? parsed.cmp ?? 0);
      const mv = Number(snapshot?.market_value ?? ((parsed.quantity * cmp) || row.estimated_value || 0));
      const stale = Boolean(snapshot?.price_is_stale) || !observedAt || Date.now() - new Date(observedAt).getTime() > 24 * 60 * 60 * 1000;
      return {
        collateralId: row.id,
        name: parsed.security_name,
        assetClass: parsed.asset_class || "Equity Shares",
        scripCode: parsed.scrip_code || snapshot?.symbol || "",
        isin: parsed.isin,
        symbol: snapshot?.symbol || "",
        exchange: parsed.exchange || "",
        quantity: parsed.quantity,
        avg6mAvg: parsed.avg_6m_avg ?? null,
        cmp,
        previousCmp: snapshot?.previous_cmp ?? null,
        marketValue: mv,
        securityCover: Number(parsed.security_cover) > 0 ? Number(parsed.security_cover) : 2.5,
        pledgor: parsed.pledgor_name || "—",
        observedAt,
        stale,
      };
    });
    const totalRepaid = repaidByApplication.get(appId) ?? repaid.get(loan.id) ?? 0;
    const outstanding = Math.max(0, (disbursed.get(loan.id) || 0) - totalRepaid);
    const collateralValue = securities.reduce((sum, security) => sum + security.marketValue, 0);
    const maximumLoanAtAgreedLtv = securities.reduce((sum, security) => sum + security.marketValue / security.securityCover, 0);
    const cashShortfall = Math.max(0, outstanding - maximumLoanAtAgreedLtv);
    const coverage = outstanding > 0 ? collateralValue / outstanding : 0;
    const lastObservedAt = securities.map((security) => security.observedAt).filter(Boolean).sort().at(-1) || null;
    result.push({
      id: loan.id,
      loanCode: loan.loan_code,
      applicationCode: app.application_code,
      borrower: displayBorrower(loan.borrowers),
      outstanding,
      collateralValue,
      cashShortfall,
      coverage,
      ltv: collateralValue > 0 ? (outstanding / collateralValue) * 100 : 0,
      status: riskStatus(coverage, outstanding),
      stalePrices: securities.filter((security) => security.stale).length,
      securities,
      lastObservedAt,
    });
  }

  return { loans: result };
}

async function inBatches<T, R>(items: T[], size: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let index = 0; index < items.length; index += size) {
    results.push(...await Promise.all(items.slice(index, index + size).map(worker)));
  }
  return results;
}

export async function refreshLASRiskPrices(): Promise<{
  success: boolean;
  updatedCount?: number;
  failedCount?: number;
  checkedCount?: number;
  error?: string;
}> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { success: true, updatedCount: 0, failedCount: 0, checkedCount: 0 };

  const dashboard = await getLASRiskDashboard();
  if (dashboard.error) return { success: false, error: dashboard.error };
  if (!dashboard.loans.length) return { success: true, updatedCount: 0, failedCount: 0, checkedCount: 0 };

  const securities = dashboard.loans.flatMap((loan) => loan.securities);
  const unique = new Map<string, LASRiskSecurity>();
  for (const security of securities) unique.set(security.isin || security.symbol || security.name, security);
  const quotes = new Map<string, Awaited<ReturnType<typeof fetchLiveStockPrice>>>();
  await inBatches([...unique.entries()], 5, async ([key, security]) => {
    // Resolve by ISIN first. Name search can return a similarly named instrument
    // from another exchange and produce a plausible but incorrect CMP.
    quotes.set(key, await fetchLiveStockPrice(security.isin || security.symbol || security.name));
  });

  const now = new Date().toISOString();
  const rowsForSnapshot: Array<Record<string, unknown>> = [];
  let updatedCount = 0;
  let failedCount = 0;

  for (const loan of dashboard.loans) {
    const current = loan.securities.map((security) => {
      const key = security.isin || security.symbol || security.name;
      const quote = quotes.get(key);
      const fresh = Boolean(quote?.success && quote.cmp && quote.cmp > 0);
      if (fresh) updatedCount += 1;
      else failedCount += 1;
      const cmp = fresh ? Number(quote!.cmp) : security.cmp;
      const priceObservedAt = fresh ? quote!.marketTime || now : security.observedAt;
      const marketValue = security.quantity * cmp;
      return { security, quote, fresh, cmp, marketValue, priceObservedAt };
    });
    const totalValue = current.reduce((sum, row) => sum + row.marketValue, 0);
    const coverage = loan.outstanding > 0 ? totalValue / loan.outstanding : 0;
    const status = riskStatus(coverage, loan.outstanding);

    for (const row of current) {
      const { security, quote, fresh, cmp, marketValue, priceObservedAt } = row;
      if (fresh) {
        const { data: collateral } = await supabase
          .from("loan_collaterals")
          .select("details")
          .eq("id", security.collateralId)
          .maybeSingle();
        let details: Record<string, unknown> = {};
        try {
          const parsedCollateral = collateral as { details?: string } | null;
          details = parsedCollateral?.details ? JSON.parse(parsedCollateral.details) as Record<string, unknown> : {};
        } catch {
          // legacy
        }
        const nextDetails = {
          ...details,
          id: security.collateralId,
          security_name: security.name,
          isin: quote?.isin || security.isin,
          quantity: security.quantity,
          cmp,
          market_value: marketValue,
          market_price_updated_at: priceObservedAt,
        };
        const { error } = await supabase
          .from("loan_collaterals")
          .update({ details: JSON.stringify(nextDetails), estimated_value: marketValue })
          .eq("id", security.collateralId);
        if (error) return { success: false, error: `Could not save ${security.name}: ${error.message}` };
      }

      rowsForSnapshot.push({
        loan_id: loan.id,
        collateral_id: security.collateralId,
        loan_code: loan.loanCode,
        security_name: security.name,
        isin: quote?.isin || security.isin || null,
        symbol: quote?.symbol || null,
        quantity: security.quantity,
        cmp,
        previous_cmp: fresh ? Number(quote?.previousClose || 0) || null : security.previousCmp,
        market_value: marketValue,
        outstanding_principal: loan.outstanding,
        coverage_ratio: coverage,
        ltv_percent: totalValue > 0 ? (loan.outstanding / totalValue) * 100 : 0,
        risk_status: status,
        price_is_stale: !fresh,
        price_observed_at: priceObservedAt,
        quote_source: fresh ? `${quote?.exchange || "Market"} · Yahoo Finance` : "Last known price",
        observed_at: now,
        recorded_by: user.id,
      });
    }
  }

  if (rowsForSnapshot.length) {
    const { error } = await supabase.from("las_risk_snapshots").insert(rowsForSnapshot);
    if (error) {
      if (error.code === "42P01" || /las_risk_snapshots.*schema cache/i.test(error.message)) {
        return { success: false, error: "Market prices refreshed, but LAS snapshot history is unavailable. Apply migration 0056_las_risk_snapshot_history.sql." };
      }
      return { success: false, error: `Market prices refreshed but snapshot history could not be saved: ${error.message}` };
    }
  }
  revalidatePath("/loans/active/risk");
  return { success: true, updatedCount, failedCount, checkedCount: securities.length };
}
