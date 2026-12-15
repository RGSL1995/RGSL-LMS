"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  FileText,
  Layers,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingDown,
  Zap,
  Info,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  refreshLASRiskPrices,
  getManualLASPositions,
  addManualLASPositionAction,
  updateManualLASPositionAction,
  deleteManualLASPositionAction,
  refreshManualLASPricesAction,
  type LASRiskLoan,
  type LASRiskStatus,
  type ManualLASPosition,
  type ManualLASPositionInput,
  type ManualLASPledgeItem,
} from "./actions";
import { fetchLiveStockPrice, lookupSecurityDetails, searchSecuritiesAction } from "@/app/loans/market-actions";
import type { SecurityRecord } from "@/lib/securities-directory";
import { LASDocumentModal } from "./las-document-modal";

type Filter = "all" | LASRiskStatus | "shortfall" | "stale";
type AdditionalPledgeDraft = Omit<ManualLASPledgeItem, "id"> & { id: string };
type AdditionalPledgeQuote = { cmp: number; symbol?: string; isin?: string; companyName?: string; exchange?: string };

const STATUS_META: Record<LASRiskStatus, { label: string; className: string; rank: number }> = {
  critical: { label: "Critical · Liquidation trigger", className: "border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300", rank: 0 },
  margin_call: { label: "Margin call · Top-up required", className: "border-orange-500/40 bg-orange-500/15 text-orange-700 dark:text-orange-300", rank: 1 },
  watch: { label: "Watch · Cover warning", className: "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300", rank: 2 },
  healthy: { label: "Healthy · Fully covered", className: "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300", rank: 3 },
  no_exposure: { label: "No drawn exposure", className: "border-border bg-muted text-muted-foreground", rank: 4 },
};

function formatINR(amount: number, decimals: number = 0): string {
  return new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(amount || 0);
}

function formatDateDDMMYYYY(dateStr?: string | null): string {
  if (!dateStr) return "-";
  const cleanStr = String(dateStr).split("T")[0].trim();
  const parts = cleanStr.split("-");
  if (parts.length === 3) {
    const [year, month, day] = parts;
    if (year.length === 4) {
      return `${day.padStart(2, "0")}/${month.padStart(2, "0")}/${year}`;
    }
  }
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return String(dateStr);
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
}

function formatQuoteTimestamp(dateStr?: string | null): string {
  if (!dateStr) return "No successful quote yet";
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return "Quote time unavailable";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

function getExchangeTag(exchange?: string | null, symbol?: string | null): string {
  const normalized = (exchange || "").trim().toUpperCase();
  if (normalized === "OTHER") return "Other";
  if (normalized.includes("NSE") && normalized.includes("BSE")) return "Other";
  if (normalized.includes("BSE")) return "BSE";
  if (normalized.includes("NSE")) return "NSE";
  const ticker = (symbol || "").trim().toUpperCase();
  if (ticker.endsWith(".BO")) return "BSE";
  if (ticker.endsWith(".NS")) return "NSE";
  return "NSE";
}

function RiskBadge({ status }: { status: LASRiskStatus }) {
  const meta = STATUS_META[status] || STATUS_META.healthy;
  return <Badge variant="outline" className={`whitespace-nowrap font-semibold text-[11px] ${meta.className}`}>{meta.label}</Badge>;
}

function FacilityPortfolioTable({
  loans,
  onOpenDocument,
}: {
  loans: LASRiskLoan[];
  onOpenDocument?: (loan: LASRiskLoan, type: "margin" | "topup") => void;
}) {
  const securityCount = loans.reduce((sum, loan) => sum + loan.securities.length, 0);
  const collateralValue = loans.reduce((sum, loan) => sum + loan.collateralValue, 0);
  const outstanding = loans.reduce((sum, loan) => sum + loan.outstanding, 0);
  const cashShortfall = loans.reduce((sum, loan) => sum + loan.cashShortfall, 0);
  const coverage = outstanding > 0 ? collateralValue / outstanding : 0;
  const rows = loans.flatMap((loan) => loan.securities.map((security) => ({ loan, security })));

  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      <Card><CardContent className="p-4"><p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Active LAS facilities</p><p className="mt-1 text-xl font-bold">{loans.length}</p></CardContent></Card>
      <Card><CardContent className="p-4"><p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Pledged securities</p><p className="mt-1 text-xl font-bold">{securityCount}</p></CardContent></Card>
      <Card><CardContent className="p-4"><p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Securities Available [CMP]</p><p className="mt-1 text-xl font-bold">₹{formatINR(collateralValue)}</p></CardContent></Card>
      <Card><CardContent className="p-4"><p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Portfolio cover</p><p className="mt-1 text-xl font-bold">{coverage.toFixed(2)}x</p></CardContent></Card>
      <Card><CardContent className="p-4"><p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Cash Shortfall</p><p className={`mt-1 text-xl font-bold ${cashShortfall > 0 ? "text-destructive" : "text-emerald-600"}`}>₹{formatINR(cashShortfall)}</p><p className="mt-1 text-[10px] text-muted-foreground">To restore agreed LTV</p></CardContent></Card>
    </div>

    <Card className="overflow-hidden">
      <CardHeader className="border-b bg-muted/20 p-4">
        <CardTitle className="text-sm">Facility linked pledged securities <Badge variant="secondary" className="ml-1">{securityCount}</Badge></CardTitle>
        <CardDescription className="text-xs">One row per pledged security, grouped by the active loan facility.</CardDescription>
      </CardHeader>
      {rows.length === 0 ? <CardContent className="p-10 text-center text-sm text-muted-foreground">No facility linked pledged securities were found. Add them to the LAS application collateral schedule and ensure the facility is active.</CardContent> : <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1150px] border-collapse text-left text-xs">
            <thead><tr className="border-b bg-muted/70 text-[10px] uppercase tracking-wide text-muted-foreground">
              <th className="p-3">Application / Loan</th><th className="p-3">Borrower</th><th className="p-3">Pledged security</th><th className="p-3 text-right">Quantity</th><th className="p-3 text-right">CMP</th><th className="p-3 text-right">Securities Available [CMP]</th><th className="p-3">Pledgor</th><th className="p-3">Cover / status</th><th className="p-3 text-right">Cash Shortfall</th><th className="p-3 text-right">Statutory Documents</th>
            </tr></thead>
            <tbody className="divide-y">
              {rows.map(({ loan, security }) => <tr key={`${loan.id}:${security.collateralId}`} className="hover:bg-muted/20">
                <td className="p-3"><Link href={`/loans/active/${loan.id}/repayment`} className="font-mono font-semibold text-primary hover:underline">{loan.loanCode}</Link><div className="text-[10px] text-muted-foreground">{loan.applicationCode}</div></td>
                <td className="p-3 font-medium">{loan.borrower}</td>
                <td className="p-3">
                  <div className="font-semibold">{security.name}</div>
                  <div className="mt-1 text-[10px] text-muted-foreground">{security.assetClass} · Market listed: {getExchangeTag(security.exchange, security.symbol)} · Avg of 6M Avg: {security.avg6mAvg ? `₹${formatINR(security.avg6mAvg, 2)}` : "—"}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                    {security.symbol && (
                      <span className="font-bold text-foreground bg-muted/80 px-1.5 py-0.5 rounded border text-[10px]">
                        {security.symbol}
                      </span>
                    )}
                    <span className="text-muted-foreground">
                      ISIN: <strong className="text-foreground select-all font-semibold">{security.isin || "—"}</strong>
                    </span>
                  </div>
                  <div className="mt-1 text-[10px] text-muted-foreground">
                    Pledged: <strong className="font-mono text-indigo-700 dark:text-indigo-300 font-bold">{formatINR(security.quantity, 0)} shares</strong>
                  </div>
                </td>
                <td className="p-3 text-right font-mono">
                  <div className="font-bold text-foreground">{formatINR(security.quantity, 0)}</div>
                  <div className="text-[10px] text-muted-foreground font-sans">shares</div>
                </td>
                <td className="p-3 text-right font-mono font-semibold">₹{formatINR(security.cmp, 2)}{security.stale && <div className="text-[9px] font-sans font-normal text-amber-700">Stale quote</div>}</td>
                <td className="p-3 text-right font-mono font-semibold">₹{formatINR(security.quantity * security.cmp)}</td>
                <td className="p-3">{security.pledgor || "—"}</td>
                <td className="p-3"><div className="font-mono">{loan.coverage.toFixed(2)}x</div><RiskBadge status={loan.status} /></td>
                {loan.securities[0]?.collateralId === security.collateralId && <td rowSpan={loan.securities.length} className="p-3 text-right font-mono font-semibold align-middle">{loan.cashShortfall > 0 ? <span className="text-destructive">₹{formatINR(loan.cashShortfall)}</span> : <span className="text-emerald-600">₹0 · Within LTV</span>}</td>}
                {loan.securities[0]?.collateralId === security.collateralId && onOpenDocument && (
                  <td rowSpan={loan.securities.length} className="p-3 text-right align-middle">
                    <div className="flex flex-col items-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => onOpenDocument(loan, "margin")}
                        className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary bg-primary/10 hover:bg-primary/20 px-2 py-1 rounded transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <FileText className="size-3" /> Margin Report
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenDocument(loan, "topup")}
                        className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-1 rounded transition-colors whitespace-nowrap cursor-pointer ${
                          loan.cashShortfall > 0 || loan.status === "critical" || loan.status === "margin_call"
                            ? "text-red-700 bg-red-100 hover:bg-red-200 border border-red-300 dark:bg-red-950/60 dark:text-red-300 dark:border-red-800"
                            : "text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300"
                        }`}
                      >
                        <AlertTriangle className="size-3" /> Top-Up Notice
                      </button>
                    </div>
                  </td>
                )}
              </tr>)}
            </tbody>
            <tfoot><tr className="border-t bg-muted/40 font-semibold"><td colSpan={5} className="p-3 text-right">Portfolio totals</td><td className="p-3 text-right font-mono">₹{formatINR(collateralValue)}</td><td colSpan={2} className="p-3 text-right font-mono">Outstanding: ₹{formatINR(outstanding)}</td><td className="p-3 text-right font-mono text-destructive">Cash Shortfall: ₹{formatINR(cashShortfall)}</td><td className="p-3" /></tr></tfoot>
          </table>
        </div>
      </CardContent>}
    </Card>
  </div>;
}

export function RiskMonitorClient({
  loans = [],
  initialManualPositions = [],
  error,
}: {
  loans: LASRiskLoan[];
  initialManualPositions: ManualLASPosition[];
  error?: string;
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"manual" | "portfolio">(loans.length > 0 ? "portfolio" : "manual");
  const [manualPositions, setManualPositions] = useState<ManualLASPosition[]>(initialManualPositions);
  const [filter, setFilter] = useState<Filter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [feedback, setFeedback] = useState("");
  const [feedbackIsError, setFeedbackIsError] = useState(false);
  const [isPending, startTransition] = useTransition();

  // Modals state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingPosition, setEditingPosition] = useState<ManualLASPosition | null>(null);
  const [quickPricePosition, setQuickPricePosition] = useState<ManualLASPosition | null>(null);
  const [quickPriceInput, setQuickPriceInput] = useState<number>(0);

  // Document generation modal state
  const [documentModalPosition, setDocumentModalPosition] = useState<ManualLASPosition | null>(null);
  const [documentModalType, setDocumentModalType] = useState<"margin" | "topup">("margin");

  const handleOpenLoanDocument = useCallback((loan: LASRiskLoan, type: "margin" | "topup") => {
    const pledgedHoldings: ManualLASPledgeItem[] = loan.securities.map((s, idx) => ({
      id: s.collateralId || `holding_${idx}`,
      pledgorName: s.pledgor || "—",
      securityName: s.name,
      assetClass: s.assetClass,
      isin: s.isin,
      symbol: s.symbol,
      scripCode: s.scripCode,
      exchange: s.exchange,
      avg6mAvg: s.avg6mAvg,
      sharesPledged: s.quantity,
      priceAtDisbursement: s.cmp,
      currentPrice: s.cmp,
    }));
    const totalShares = pledgedHoldings.reduce((sum, h) => sum + h.sharesPledged, 0);
    const totalMarketValue = loan.collateralValue;
    const currentPrice = totalShares > 0 ? totalMarketValue / totalShares : 0;
    const pos: ManualLASPosition = {
      id: loan.id,
      borrowerName: loan.borrower,
      loanCode: loan.loanCode,
      securityName: pledgedHoldings.length > 1 ? `${pledgedHoldings.length} pledged securities` : pledgedHoldings[0]?.securityName || "Equity Shares",
      isin: pledgedHoldings[0]?.isin || "",
      symbol: pledgedHoldings[0]?.symbol || "",
      exchange: pledgedHoldings[0]?.exchange || "",
      sharesPledged: totalShares,
      priceAtDisbursement: currentPrice,
      currentPrice,
      disbursementDate: new Date().toISOString().split("T")[0],
      maturityDate: "",
      outstandingAmount: loan.outstanding,
      disbursedAmount: loan.outstanding,
      requiredCover: loan.securities[0]?.securityCover || 2.5,
      pledgorName: [...new Set(pledgedHoldings.map((h) => h.pledgorName).filter((n) => n && n !== "—"))].join(", ") || "—",
      pledgedHoldings,
      remarks: "",
      lastPriceUpdatedAt: loan.lastObservedAt,
      disbursementValue: totalMarketValue,
      initialCover: loan.coverage,
      currentMarketValue: totalMarketValue,
      priceFallPercent: 0,
      currentSecurityCover: loan.coverage,
      securityRequired: loan.outstanding * (loan.securities[0]?.securityCover || 2.5),
      shortfallAmount: Math.max(0, loan.outstanding * (loan.securities[0]?.securityCover || 2.5) - totalMarketValue),
      cashShortfall: loan.cashShortfall,
      topUpSharesRequired: 0,
      status: loan.status,
    };
    setDocumentModalPosition(pos);
    setDocumentModalType(type);
  }, []);

  // New Position Draft State
  const [draft, setDraft] = useState<ManualLASPositionInput>({
    borrowerName: "",
    loanCode: "",
    securityName: "",
    assetClass: "Equity Shares",
    isin: "",
    symbol: "",
    scripCode: "",
    avg6mAvg: null,
    sharesPledged: 0,
    priceAtDisbursement: 0,
    currentPrice: 0,
    disbursementDate: new Date().toISOString().split("T")[0],
    maturityDate: "",
    outstandingAmount: 0,
    disbursedAmount: 0,
    requiredCover: 3.5,
    pledgorName: "",
    remarks: "",
  });
  const [additionalPledges, setAdditionalPledges] = useState<AdditionalPledgeDraft[]>([]);
  const [additionalSearchResults, setAdditionalSearchResults] = useState<Record<string, SecurityRecord[]>>({});
  const [additionalDropdownId, setAdditionalDropdownId] = useState<string | null>(null);
  const [additionalQuoteLoading, setAdditionalQuoteLoading] = useState<Record<string, boolean>>({});
  const [additionalLookupLoading, setAdditionalLookupLoading] = useState<Record<string, boolean>>({});
  const [additionalQuoteResults, setAdditionalQuoteResults] = useState<Record<string, AdditionalPledgeQuote | undefined>>({});
  const [additionalQuoteErrors, setAdditionalQuoteErrors] = useState<Record<string, string | undefined>>({});

  // Stock Search / Live Quote Resolution State for Add Modal
  const [stockSuggestions, setStockSuggestions] = useState<SecurityRecord[]>([]);
  const [showStockDropdown, setShowStockDropdown] = useState(false);
  const [isFetchingQuote, setIsFetchingQuote] = useState(false);
  const [liveQuoteResult, setLiveQuoteResult] = useState<{
    symbol: string;
    cmp: number;
    prevClose?: number;
    isin?: string;
    companyName?: string;
    exchange?: string;
  } | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  // Stock Search / Live Quote Resolution State for Edit Modal
  const [editIsFetchingQuote, setEditIsFetchingQuote] = useState(false);
  const [editQuoteResult, setEditQuoteResult] = useState<{
    symbol: string;
    cmp: number;
    prevClose?: number;
    isin?: string;
    companyName?: string;
    exchange?: string;
  } | null>(null);
  const [editQuoteError, setEditQuoteError] = useState<string | null>(null);

  // Autocomplete change handler for Add Modal
  const handleStockNameChange = (val: string) => {
    setDraft((prev) => ({ ...prev, securityName: val }));
    setQuoteError(null);
    if (val.trim().length >= 2) {
      searchSecuritiesAction(val.trim()).then((results) => {
        setStockSuggestions(results);
        setShowStockDropdown(results.length > 0);
      });
    } else {
      setStockSuggestions([]);
      setShowStockDropdown(false);
    }
  };

  const handleSelectSuggestion = async (item: SecurityRecord) => {
    setShowStockDropdown(false);
    setStockSuggestions([]);
    setIsFetchingQuote(true);
    setQuoteError(null);
    setLiveQuoteResult(null);

    setDraft((prev) => ({
      ...prev,
      securityName: item.companyName,
      symbol: item.symbol,
      isin: item.isin || prev.isin,
    }));

    try {
      const quote = await fetchLiveStockPrice(item.symbol || item.companyName);
      setIsFetchingQuote(false);
      if (quote.success && quote.cmp) {
        setLiveQuoteResult({
          symbol: quote.symbol || item.symbol,
          cmp: quote.cmp,
          prevClose: quote.previousClose,
          isin: quote.isin || item.isin,
          companyName: quote.companyName || item.companyName,
          exchange: quote.exchange || "NSE",
        });
        setDraft((prev) => ({
          ...prev,
          securityName: quote.companyName || item.companyName,
          symbol: quote.symbol || item.symbol,
          isin: quote.isin || item.isin || prev.isin,
          exchange: quote.exchange || "NSE",
          currentPrice: quote.cmp!,
          priceAtDisbursement: prev.priceAtDisbursement === 0 ? quote.cmp! : prev.priceAtDisbursement,
        }));
      } else {
        setQuoteError(quote.error || "No live tick feed found. You can enter CMP manually.");
      }
    } catch {
      setIsFetchingQuote(false);
      setQuoteError("Unable to fetch market price. Enter CMP manually.");
    }
  };

  const handleFetchDraftQuote = async () => {
    const query = (draft.symbol || "").trim() || (draft.securityName || "").trim() || (draft.isin || "").trim();
    if (!query) {
      alert("Please enter a Stock Name, Symbol (e.g. ORIANA, GPECO, MYMUDRA) or ISIN Code.");
      return;
    }
    setIsFetchingQuote(true);
    setQuoteError(null);
    setLiveQuoteResult(null);

    try {
      const quote = await fetchLiveStockPrice(query);
      setIsFetchingQuote(false);
      if (quote.success && quote.cmp) {
        setLiveQuoteResult({
          symbol: quote.symbol || draft.symbol || query,
          cmp: quote.cmp,
          prevClose: quote.previousClose,
          isin: quote.isin || draft.isin,
          companyName: quote.companyName || draft.securityName,
          exchange: quote.exchange || "NSE",
        });
        setDraft((prev) => ({
          ...prev,
          securityName: quote.companyName || prev.securityName || query,
          symbol: quote.symbol || prev.symbol,
          isin: quote.isin || prev.isin,
          exchange: quote.exchange || "NSE",
          currentPrice: quote.cmp!,
          priceAtDisbursement: prev.priceAtDisbursement === 0 ? quote.cmp! : prev.priceAtDisbursement,
        }));
      } else {
        setQuoteError(quote.error || "No live exchange quote found. Please enter CMP manually.");
      }
    } catch {
      setIsFetchingQuote(false);
      setQuoteError("Service unavailable. Enter CMP manually.");
    }
  };

  const updateAdditionalPledge = (pledgeId: string, changes: Partial<AdditionalPledgeDraft>) => {
    setAdditionalPledges((rows) => rows.map((row) => row.id === pledgeId ? { ...row, ...changes } : row));
  };

  const handleAdditionalSecurityNameChange = (pledgeId: string, value: string) => {
    updateAdditionalPledge(pledgeId, { securityName: value });
    setAdditionalQuoteErrors((errors) => ({ ...errors, [pledgeId]: undefined }));
    if (value.trim().length < 2) {
      setAdditionalSearchResults((results) => ({ ...results, [pledgeId]: [] }));
      if (additionalDropdownId === pledgeId) setAdditionalDropdownId(null);
      return;
    }
    searchSecuritiesAction(value.trim()).then((results) => {
      setAdditionalSearchResults((current) => ({ ...current, [pledgeId]: results }));
      setAdditionalDropdownId(results.length ? pledgeId : null);
    });
  };

  const fetchAdditionalPledgeQuote = async (
    pledgeId: string,
    queryOverride?: string,
    fallback?: Partial<AdditionalPledgeDraft>,
  ) => {
    const row = additionalPledges.find((item) => item.id === pledgeId);
    if (!row) return;
    const candidate = { ...row, ...fallback };
    const query = queryOverride?.trim() || candidate.symbol.trim() || candidate.isin.trim() || candidate.securityName.trim();
    if (!query) {
      setAdditionalQuoteErrors((errors) => ({ ...errors, [pledgeId]: "Enter a security name, symbol, or ISIN first." }));
      return;
    }

    setAdditionalQuoteLoading((loading) => ({ ...loading, [pledgeId]: true }));
    setAdditionalQuoteErrors((errors) => ({ ...errors, [pledgeId]: undefined }));
    setAdditionalQuoteResults((results) => ({ ...results, [pledgeId]: undefined }));
    try {
      const quote = await fetchLiveStockPrice(query);
      if (!quote.success || !quote.cmp) {
        setAdditionalQuoteErrors((errors) => ({ ...errors, [pledgeId]: quote.error || "No live quote found. Enter CMP manually." }));
        return;
      }
      const resolved = {
        securityName: quote.companyName || candidate.securityName || query,
        symbol: quote.symbol || candidate.symbol,
        isin: quote.isin || candidate.isin,
        exchange: quote.exchange || "NSE",
        currentPrice: quote.cmp,
        priceAtDisbursement: candidate.priceAtDisbursement > 0 ? candidate.priceAtDisbursement : quote.cmp,
      };
      updateAdditionalPledge(pledgeId, resolved);
      setAdditionalQuoteResults((results) => ({
        ...results,
        [pledgeId]: { cmp: quote.cmp!, symbol: resolved.symbol, isin: resolved.isin, companyName: resolved.securityName, exchange: quote.exchange || "NSE" },
      }));
    } catch {
      setAdditionalQuoteErrors((errors) => ({ ...errors, [pledgeId]: "Market price lookup failed. Enter CMP manually." }));
    } finally {
      setAdditionalQuoteLoading((loading) => ({ ...loading, [pledgeId]: false }));
    }
  };

  const selectAdditionalSecurity = (pledgeId: string, item: SecurityRecord) => {
    const details = { securityName: item.companyName, symbol: item.symbol, isin: item.isin || "" };
    updateAdditionalPledge(pledgeId, details);
    setAdditionalDropdownId(null);
    setAdditionalSearchResults((results) => ({ ...results, [pledgeId]: [] }));
    void fetchAdditionalPledgeQuote(pledgeId, item.symbol || item.companyName, details);
  };

  const resolveAdditionalSecurityIsin = async (pledgeId: string) => {
    const row = additionalPledges.find((item) => item.id === pledgeId);
    if (!row) return;
    const query = row.isin.trim() || row.symbol.trim() || row.securityName.trim();
    if (!query) {
      setAdditionalQuoteErrors((errors) => ({ ...errors, [pledgeId]: "Enter an ISIN, symbol, or security name first." }));
      return;
    }
    setAdditionalLookupLoading((loading) => ({ ...loading, [pledgeId]: true }));
    setAdditionalQuoteErrors((errors) => ({ ...errors, [pledgeId]: undefined }));
    try {
      const result = await lookupSecurityDetails(query);
      if (!result.found) {
        setAdditionalQuoteErrors((errors) => ({ ...errors, [pledgeId]: "Security details were not found. Check the ISIN or symbol." }));
        return;
      }
      updateAdditionalPledge(pledgeId, {
        securityName: result.companyName || row.securityName,
        symbol: result.symbol || row.symbol,
        isin: result.isin || row.isin,
      });
    } catch {
      setAdditionalQuoteErrors((errors) => ({ ...errors, [pledgeId]: "Could not look up the security details." }));
    } finally {
      setAdditionalLookupLoading((loading) => ({ ...loading, [pledgeId]: false }));
    }
  };

  const handleFetchEditQuote = async () => {
    if (!editingPosition) return;
    const query = (editingPosition.symbol || "").trim() || (editingPosition.securityName || "").trim() || (editingPosition.isin || "").trim();
    if (!query) {
      alert("Please enter a Stock Name, Symbol or ISIN Code to fetch price.");
      return;
    }
    setEditIsFetchingQuote(true);
    setEditQuoteError(null);
    setEditQuoteResult(null);

    try {
      const quote = await fetchLiveStockPrice(query);
      setEditIsFetchingQuote(false);
      if (quote.success && quote.cmp) {
        setEditQuoteResult({
          symbol: quote.symbol || editingPosition.symbol || query,
          cmp: quote.cmp,
          prevClose: quote.previousClose,
          isin: quote.isin || editingPosition.isin,
          companyName: quote.companyName || editingPosition.securityName,
          exchange: quote.exchange || "NSE",
        });
        setEditingPosition((prev) => prev ? ({
          ...prev,
          securityName: quote.companyName || prev.securityName,
          symbol: quote.symbol || prev.symbol,
          isin: quote.isin || prev.isin,
          exchange: quote.exchange || "NSE",
          currentPrice: quote.cmp!,
        }) : null);
      } else {
        setEditQuoteError(quote.error || "No live exchange quote found. Enter CMP manually.");
      }
    } catch {
      setEditIsFetchingQuote(false);
      setEditQuoteError("Service unavailable. Enter CMP manually.");
    }
  };

  // Filtered & Sorted Manual Positions
  const filteredManualPositions = useMemo(() => {
    return manualPositions
      .filter((pos) => {
        if (filter === "critical") return pos.status === "critical";
        if (filter === "margin_call") return pos.status === "margin_call";
        if (filter === "watch") return pos.status === "watch";
        if (filter === "healthy") return pos.status === "healthy";
        if (filter === "shortfall") return pos.shortfallAmount > 0;
        return true;
      })
      .filter((pos) => {
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase();
        return (
          pos.borrowerName.toLowerCase().includes(q) ||
          pos.securityName.toLowerCase().includes(q) ||
          pos.pledgorName.toLowerCase().includes(q) ||
          pos.pledgedHoldings.some((holding) => `${holding.pledgorName} ${holding.securityName} ${holding.isin} ${holding.symbol}`.toLowerCase().includes(q)) ||
          pos.isin.toLowerCase().includes(q) ||
          pos.symbol.toLowerCase().includes(q) ||
          pos.loanCode.toLowerCase().includes(q)
        );
      });
  }, [manualPositions, filter, searchQuery]);

  // Aggregates for Manual Positions
  const totalManualOutstanding = manualPositions.reduce((sum, p) => sum + p.outstandingAmount, 0);
  const totalManualDisbursed = manualPositions.reduce((sum, p) => sum + p.disbursedAmount, 0);
  const totalManualMarketValue = manualPositions.reduce((sum, p) => sum + p.currentMarketValue, 0);
  const totalManualRequiredCollateral = manualPositions.reduce((sum, p) => sum + p.securityRequired, 0);
  const totalManualShortfall = manualPositions.reduce((sum, p) => sum + p.shortfallAmount, 0);
  const totalManualCashShortfall = manualPositions.reduce((sum, p) => sum + p.cashShortfall, 0);
  const totalManualMarginCalls = manualPositions.filter((p) => p.status === "margin_call" || p.status === "critical").length;
  const overallCover = totalManualOutstanding > 0 ? totalManualMarketValue / totalManualOutstanding : 0;
  const overallRequiredCover = totalManualOutstanding > 0 ? totalManualRequiredCollateral / totalManualOutstanding : 0;

  // Add Position Form Calculations (Live Draft Preview)
  const draftPledges = [
    { pledgorName: draft.pledgorName || "", securityName: draft.securityName, assetClass: draft.assetClass || "Equity Shares", isin: draft.isin || "", symbol: draft.symbol || "", scripCode: draft.scripCode || "", exchange: draft.exchange || "", avg6mAvg: draft.avg6mAvg ?? null, sharesPledged: draft.sharesPledged, priceAtDisbursement: draft.priceAtDisbursement, currentPrice: draft.currentPrice || draft.priceAtDisbursement },
    ...additionalPledges,
  ];
  const draftTotalShares = draftPledges.reduce((sum, holding) => sum + Number(holding.sharesPledged || 0), 0);
  const draftDisbValue = draftPledges.reduce((sum, holding) => sum + Number(holding.sharesPledged || 0) * Number(holding.priceAtDisbursement || 0), 0);
  const draftCurrentValue = draftPledges.reduce((sum, holding) => sum + Number(holding.sharesPledged || 0) * Number(holding.currentPrice || holding.priceAtDisbursement || 0), 0);
  const draftPriceFall = draftDisbValue > 0
    ? ((draftCurrentValue - draftDisbValue) / draftDisbValue) * 100
    : 0;
  const draftCover = draft.outstandingAmount > 0 ? draftCurrentValue / draft.outstandingAmount : 0;
  const draftSecurityReq = draft.outstandingAmount * draft.requiredCover;
  const draftShortfall = Math.max(0, draftSecurityReq - draftCurrentValue);

  // Handle Add Position
  const handleAddPosition = async () => {
    if (!draft.borrowerName.trim()) {
      alert("Please enter Borrower Name");
      return;
    }
    if (!draft.securityName.trim()) {
      alert("Please enter Security / Stock Name");
      return;
    }
    if (!draft.pledgorName?.trim()) {
      alert("Please enter the primary pledgor name.");
      return;
    }
    if (draft.outstandingAmount <= 0 || draftPledges.some((holding) => !holding.pledgorName.trim() || !holding.securityName.trim() || holding.sharesPledged <= 0 || holding.priceAtDisbursement <= 0)) {
      alert("Enter a pledgor, security, positive share quantity, and disbursement price for every pledge row, plus a valid outstanding amount.");
      return;
    }

    startTransition(async () => {
      const pledgesWithIds = draftPledges.map((holding, index) => ({ ...holding, id: `holding_${Date.now()}_${index + 1}` }));
      const res = await addManualLASPositionAction({ ...draft, pledgedHoldings: pledgesWithIds });
      if (res.success && res.position) {
        setManualPositions((prev) => [res.position!, ...prev]);
        setIsAddModalOpen(false);
        setFeedback("New LAS position added and risk metrics calculated successfully.");
        // Reset draft
        setDraft({
          borrowerName: "",
          loanCode: "",
          securityName: "",
          assetClass: "Equity Shares",
          isin: "",
          symbol: "",
          scripCode: "",
          avg6mAvg: null,
          exchange: "",
          sharesPledged: 0,
          priceAtDisbursement: 0,
          currentPrice: 0,
          disbursementDate: new Date().toISOString().split("T")[0],
          maturityDate: "",
          outstandingAmount: 0,
          disbursedAmount: 0,
          requiredCover: 3.5,
          pledgorName: "",
          remarks: "",
        });
        setAdditionalPledges([]);
      } else {
        setFeedback(res.error || "Failed to add position.");
      }
    });
  };

  // Handle Update Position
  const handleUpdatePosition = async () => {
    if (!editingPosition) return;
    if (editingPosition.pledgedHoldings.some((holding) => !holding.pledgorName.trim() || !holding.securityName.trim() || holding.sharesPledged <= 0 || holding.priceAtDisbursement <= 0)) {
      alert("Each pledge line needs a pledgor, security, positive share quantity, and disbursement price.");
      return;
    }
    startTransition(async () => {
      const res = await updateManualLASPositionAction(editingPosition.id, {
        borrowerName: editingPosition.borrowerName,
        loanCode: editingPosition.loanCode,
        securityName: editingPosition.securityName,
        assetClass: editingPosition.assetClass,
        isin: editingPosition.isin,
        symbol: editingPosition.symbol,
        scripCode: editingPosition.scripCode,
        exchange: editingPosition.exchange,
        avg6mAvg: editingPosition.avg6mAvg,
        sharesPledged: editingPosition.sharesPledged,
        priceAtDisbursement: editingPosition.priceAtDisbursement,
        currentPrice: editingPosition.currentPrice,
        disbursementDate: editingPosition.disbursementDate,
        maturityDate: editingPosition.maturityDate || "",
        outstandingAmount: editingPosition.outstandingAmount,
        disbursedAmount: editingPosition.disbursedAmount,
        requiredCover: editingPosition.requiredCover,
        pledgorName: editingPosition.pledgorName,
        ...(editingPosition.pledgedHoldings.length > 1 ? { pledgedHoldings: editingPosition.pledgedHoldings } : {}),
        remarks: editingPosition.remarks,
      });

      if (res.success && res.position) {
        setManualPositions((prev) => prev.map((p) => (p.id === res.position!.id ? res.position! : p)));
        setEditingPosition(null);
        setFeedback("Position updated and risk metrics recalculated.");
      } else {
        setFeedback(res.error || "Failed to update position.");
      }
    });
  };

  // Handle Quick CMP Update
  const handleSaveQuickPrice = async () => {
    if (!quickPricePosition || quickPriceInput <= 0) return;
    startTransition(async () => {
      const res = await updateManualLASPositionAction(quickPricePosition.id, {
        currentPrice: quickPriceInput,
      });
      if (res.success && res.position) {
        setManualPositions((prev) => prev.map((p) => (p.id === res.position!.id ? res.position! : p)));
        setQuickPricePosition(null);
        setFeedback(`Updated market price for ${quickPricePosition.securityName} to ₹${formatINR(quickPriceInput, 2)}.`);
      }
    });
  };

  // Handle Delete Position
  const handleDeletePosition = async (id: string, name: string) => {
    if (!confirm(`Are you sure you want to remove the LAS position for "${name}"?`)) return;
    startTransition(async () => {
      const res = await deleteManualLASPositionAction(id);
      if (res.success) {
        setManualPositions((prev) => prev.filter((p) => p.id !== id));
        setFeedback("Position deleted successfully.");
      } else {
        setFeedback(res.error || "Failed to delete position.");
      }
    });
  };

  // Refresh both the manual monitor and the facility-linked collateral snapshot.
  const handleLiveRefreshAll = useCallback(() => {
    setFeedback("");
    setFeedbackIsError(false);
    startTransition(async () => {
      const [manualResult, facilityResult] = await Promise.all([
        refreshManualLASPricesAction(),
        refreshLASRiskPrices(),
      ]);
      const refreshed = await getManualLASPositions();
      setManualPositions(refreshed.positions);
      router.refresh();

      const updated = (manualResult.updatedCount || 0) + (facilityResult.updatedCount || 0);
      const failed = (manualResult.failedCount || 0) + (facilityResult.failedCount || 0);
      const errors = [manualResult.error, facilityResult.error].filter(Boolean);
      if (errors.length) {
        setFeedbackIsError(true);
        setFeedback(`Quote refresh incomplete: ${errors.join(" · ")}`);
      } else if (failed) {
        setFeedbackIsError(true);
        setFeedback(`Updated ${updated} live quote(s); ${failed} could not be refreshed and remain at their last saved CMP.`);
      } else {
        setFeedback(`Live market quotes updated: ${updated} quote(s).`);
      }
    });
  }, [router, startTransition]);

  // Refresh as the monitor opens so saved CMP values do not masquerade as live prices.
  useEffect(() => {
    handleLiveRefreshAll();
  }, [handleLiveRefreshAll]);

  return (
    <div className="space-y-6">
      {/* TOP INSTITUTIONAL HERO HEADER */}
      <div className="relative overflow-hidden rounded-2xl border border-border/80 bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 p-6 text-white shadow-xl">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_80%_80%_at_50%_-20%,rgba(120,119,198,0.15),rgba(255,255,255,0))] pointer-events-none" />
        <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[10px] font-extrabold uppercase tracking-widest bg-white/10 text-slate-200 px-2.5 py-1 rounded-md border border-white/15">
                LAS RISK MONITORING
              </span>
              <span className="inline-flex items-center gap-1.5 text-[11px] bg-emerald-500/20 text-emerald-300 px-2.5 py-0.5 rounded-full border border-emerald-500/30 font-medium">
                <span className="size-2 rounded-full bg-emerald-400 animate-pulse" />
                Quote feed · refreshed on open
              </span>
            </div>
            <h1 className="text-2xl font-black tracking-tight text-white sm:text-3xl">
              Loan Against Securities (LAS) Monitor
            </h1>
            <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
              Current market quotes for pledged securities, compared with disbursement prices. Each CMP shows when it was last refreshed.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Button
              onClick={() => setIsAddModalOpen(true)}
              className="bg-indigo-600 hover:bg-indigo-500 text-white h-10 px-4 gap-2 text-xs font-bold shadow-lg shadow-indigo-600/30 transition-all hover:scale-[1.02]"
            >
              <Plus className="size-4" />
              + Add LAS Position
            </Button>
            <Button
              variant="outline"
              onClick={handleLiveRefreshAll}
              disabled={isPending}
              className="bg-white/10 hover:bg-white/20 text-white border-white/20 h-10 px-3.5 gap-2 text-xs font-semibold backdrop-blur-sm"
            >
              <RefreshCw className={`size-3.5 ${isPending ? "animate-spin text-indigo-400" : "text-slate-300"}`} />
              {isPending ? "Syncing Market Feeds…" : "Sync Live Quotes"}
            </Button>
          </div>
        </div>
      </div>

      <div className="flex w-fit gap-1 rounded-xl border bg-muted/40 p-1">
        <button type="button" onClick={() => setActiveTab("portfolio")} className={`rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${activeTab === "portfolio" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
          Facility Pledged Securities <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px]">{loans.reduce((sum, loan) => sum + loan.securities.length, 0)}</span>
        </button>
        <button type="button" onClick={() => setActiveTab("manual")} className={`rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${activeTab === "manual" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
          Manual Positions <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px]">{manualPositions.reduce((sum, position) => sum + position.pledgedHoldings.length, 0)}</span>
        </button>
      </div>

      {/* Feedback / Alert Notice */}
      {(error || feedback) && (
        <div
          className={`rounded-xl border p-3.5 text-xs flex items-center justify-between gap-3 shadow-xs animate-in fade-in ${
            error || feedbackIsError
              ? "border-destructive/40 bg-destructive/10 text-destructive dark:text-red-300"
              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
          }`}
        >
          <div className="flex items-center gap-2.5">
            {error || feedbackIsError ? <AlertTriangle className="size-4.5 shrink-0" /> : <CheckCircle2 className="size-4.5 shrink-0 text-emerald-500" />}
            <span className="font-medium">{error || feedback}</span>
          </div>
          <button type="button" onClick={() => setFeedback("")} className="text-xs opacity-70 hover:opacity-100 p-1">✕</button>
        </div>
      )}

      {activeTab === "portfolio" ? (
        <FacilityPortfolioTable loans={loans} onOpenDocument={handleOpenLoanDocument} />
      ) : <>
      {/* 4 EXECUTIVE KPI METRIC CARDS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
        {/* Card 1: Pledged Market Value */}
        <Card className="shadow-xs border-l-4 border-l-indigo-600 bg-card hover:shadow-md transition-shadow">
          <CardHeader className="pb-1.5 flex flex-row items-center justify-between space-y-0 text-muted-foreground">
            <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Current Market Value</span>
            <div className="p-1.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400">
              <Layers className="size-4" />
            </div>
          </CardHeader>
          <CardContent className="space-y-1">
            <div className="text-2xl font-black font-mono tracking-tight text-foreground">
              ₹{formatINR(totalManualMarketValue, 0)}
            </div>
            <div className="text-[11px] text-muted-foreground flex items-center gap-1.5">
              <span>Across <strong className="text-foreground">{manualPositions.reduce((sum, position) => sum + position.pledgedHoldings.length, 0)}</strong> pledged security line(s)</span>
            </div>
          </CardContent>
        </Card>

        {/* Card 2: Outstanding loan amount */}
        <Card className="shadow-xs border-l-4 border-l-blue-600 bg-card hover:shadow-md transition-shadow">
          <CardHeader className="pb-1.5 flex flex-row items-center justify-between space-y-0 text-muted-foreground">
            <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Outstanding Amount</span>
            <div className="p-1.5 rounded-md bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400">
              <Activity className="size-4" />
            </div>
          </CardHeader>
          <CardContent className="space-y-1">
            <div className="text-2xl font-black font-mono tracking-tight text-blue-600 dark:text-blue-400">
              ₹{formatINR(totalManualOutstanding, 0)}
            </div>
            <div className="text-[11px] text-muted-foreground">
              Original disbursed: ₹{formatINR(totalManualDisbursed, 0)}
            </div>
          </CardContent>
        </Card>

        {/* Card 3: Aggregate Security Cover (**X) */}
        <Card className={`shadow-xs border-l-4 bg-card hover:shadow-md transition-shadow ${overallCover < 1.75 ? "border-l-red-600" : overallCover < 2.5 ? "border-l-amber-500" : "border-l-emerald-600"}`}>
          <CardHeader className="pb-1.5 flex flex-row items-center justify-between space-y-0 text-muted-foreground">
            <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Portfolio Current Cover · Actual</span>
            <div className={`p-1.5 rounded-md ${overallCover < 1.75 ? "bg-red-50 text-red-600 dark:bg-red-950/50" : overallCover < 2.5 ? "bg-amber-50 text-amber-600 dark:bg-amber-950/50" : "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50"}`}>
              <ShieldCheck className="size-4" />
            </div>
          </CardHeader>
          <CardContent className="space-y-1">
            <div className={`text-2xl font-black font-mono tracking-tight ${overallCover < 1.75 ? "text-destructive" : overallCover < 2.5 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>
              {overallCover > 0 ? `${overallCover.toFixed(2)}x` : "—"}
            </div>
            <div className="text-[11px] text-muted-foreground">
              Required: {overallRequiredCover > 0 ? `${overallRequiredCover.toFixed(2)}x agreed` : "—"} · Current collateral ÷ exposure
            </div>
          </CardContent>
        </Card>

        {/* Card 4: Margin Shortfall & Action Required */}
        <Card className={`shadow-xs border-l-4 bg-card hover:shadow-md transition-shadow ${totalManualShortfall > 0 ? "border-l-red-600" : "border-l-slate-400"}`}>
          <CardHeader className="pb-1.5 flex flex-row items-center justify-between space-y-0 text-muted-foreground">
            <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Margin Shortfall</span>
            <div className={`p-1.5 rounded-md ${totalManualShortfall > 0 ? "bg-red-50 text-red-600 dark:bg-red-950/50" : "bg-muted text-muted-foreground"}`}>
              <AlertTriangle className="size-4" />
            </div>
          </CardHeader>
          <CardContent className="space-y-1">
            <div className={`text-2xl font-black font-mono tracking-tight ${totalManualShortfall > 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}`}>
              {totalManualShortfall > 0 ? `₹${formatINR(totalManualShortfall, 0)}` : "₹0 (Nil)"}
            </div>
            <div className="text-[11px] text-muted-foreground">
              {totalManualMarginCalls > 0 ? (
                <span className="text-red-600 dark:text-red-400 font-bold">{totalManualMarginCalls} position(s) require top-up</span>
              ) : (
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">All positions fully covered</span>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Cash repayment required to restore the agreed LTV */}
        <Card className={`shadow-xs border-l-4 bg-card hover:shadow-md transition-shadow ${totalManualCashShortfall > 0 ? "border-l-red-600" : "border-l-emerald-600"}`}>
          <CardHeader className="pb-1.5 flex flex-row items-center justify-between space-y-0 text-muted-foreground">
            <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Cash Shortfall</span>
            <div className={`p-1.5 rounded-md ${totalManualCashShortfall > 0 ? "bg-red-50 text-red-600 dark:bg-red-950/50" : "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50"}`}>
              <Activity className="size-4" />
            </div>
          </CardHeader>
          <CardContent className="space-y-1">
            <div className={`text-2xl font-black font-mono tracking-tight ${totalManualCashShortfall > 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}`}>
              ₹{formatINR(totalManualCashShortfall, 0)}
            </div>
            <div className="text-[11px] text-muted-foreground">Repayment needed to meet agreed LTV</div>
          </CardContent>
        </Card>
      </div>

      {/* Main Table Card */}
      <Card className="shadow-sm border rounded-xl overflow-hidden">
        <CardHeader className="p-4 sm:p-5 border-b flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-muted/20">
          <div>
            <CardTitle className="text-sm font-bold flex items-center gap-2 text-foreground">
              <ShieldAlert className="size-4 text-indigo-600 dark:text-indigo-400" />
              Pledged Shares & Real-Time LAS Monitor
            </CardTitle>
            <CardDescription className="text-xs mt-0.5">
              Live CMP and market value, agreed security cover, collateral shortfall, and repayment needed to restore the agreed LTV.
            </CardDescription>
          </div>

          {/* Search & Filter Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-56 sm:w-64">
              <Search className="absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
              <Input
                placeholder="Search borrower, symbol, ISIN..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-8 pl-8 text-xs bg-background"
              />
            </div>
            <select
              value={filter}
              onChange={(e) => setFilter(e.target.value as Filter)}
              className="h-8 rounded-md border border-input bg-background px-3 text-xs font-medium focus:ring-1 focus:ring-indigo-500"
            >
              <option value="all">All Positions ({manualPositions.length})</option>
              <option value="critical">Critical (&le;1.50x / Fall &gt;35%)</option>
              <option value="margin_call">Margin Call (&le;1.75x / Fall &gt;25%)</option>
              <option value="watch">Watch (&lt;Required / Fall &gt;15%)</option>
              <option value="healthy">Healthy (&ge;Required Cover)</option>
              <option value="shortfall">Shortfall Only</option>
            </select>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] table-fixed text-xs text-left border-collapse">
              <thead>
                <tr className="bg-muted/80 border-b border-border text-[11px] font-bold text-foreground uppercase tracking-wider">
                  <th className="w-[22%] p-3 border-r font-bold">Borrower & Facility</th>
                  <th className="w-[20%] p-3 border-r">Pledged Security</th>
                  <th className="w-[24%] p-3 border-r">Market Snapshot</th>
                  <th className="w-[14%] p-3 border-r text-center">Cover</th>
                  <th className="w-[20%] p-3">Shortfall & Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border font-mono text-xs">
                {filteredManualPositions.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-10 text-center text-muted-foreground font-sans text-xs">
                      <ShieldCheck className="size-8 mx-auto text-muted-foreground/40 mb-2" />
                      {manualPositions.length === 0
                        ? 'No manual LAS positions recorded yet. Click "+ Add LAS Position" to enter and monitor your pledged equities.'
                        : "No positions match the current search / filter criteria."}
                    </td>
                  </tr>
                ) : (
                  filteredManualPositions.flatMap((pos) => {
                    return pos.pledgedHoldings.map((holding, holdingIndex) => {
                      const holdingPriceFallPercent = holding.priceAtDisbursement > 0
                        ? ((holding.currentPrice - holding.priceAtDisbursement) / holding.priceAtDisbursement) * 100
                        : 0;
                      const isFalling = holdingPriceFallPercent < 0;
                      return (
                      <tr key={`${pos.id}:${holding.id}`} className="hover:bg-muted/30 transition-colors">
                        {/* 1. Borrower / Loan Code (Highlighted & Highly Visible) */}
                        {holdingIndex === 0 && <td rowSpan={pos.pledgedHoldings.length} className="p-3 border-r font-sans align-middle break-words">
                          <div className="flex items-start gap-1.5 mb-1.5">
                            <Building2 className="size-3.5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                            <span className="font-extrabold text-[13px] text-foreground tracking-tight leading-snug">
                              {pos.borrowerName}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 font-mono font-bold text-[11px] bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded border border-indigo-200 dark:border-indigo-800 shadow-2xs">
                              <Layers className="size-3" />
                              {pos.loanCode || "—"}
                            </span>
                            {pos.pledgorName && pos.pledgorName !== "—" && (
                              <span className="text-[10px] text-muted-foreground font-medium bg-muted/60 px-1.5 py-0.5 rounded border">
                                Pledgor: <strong className="text-foreground">{pos.pledgorName}</strong>
                              </span>
                            )}
                          </div>
                          <div className="mt-2 space-y-1 border-t pt-2 text-[10px] text-muted-foreground">
                            <div className="flex justify-between gap-2"><span>Sanctioned Amount</span><strong className="text-foreground">{pos.disbursedAmount > 0 ? `₹${formatINR(pos.disbursedAmount, 0)}` : "Not entered"}</strong></div>
                            <div className="flex justify-between gap-2"><span>Disbursed Amount</span><strong className="text-foreground">{pos.disbursedAmount > 0 ? `₹${formatINR(pos.disbursedAmount, 0)}` : "Not entered"}</strong></div>
                            <div className="flex justify-between gap-2"><span>Disbursement date</span><strong className="text-foreground">{formatDateDDMMYYYY(pos.disbursementDate)}</strong></div>
                            <div className="flex justify-between gap-2"><span>Outstanding Amount</span><strong className="text-foreground">₹{formatINR(pos.outstandingAmount, 0)}</strong></div>
                            <div className="flex justify-between gap-2"><span>Maturity Date</span><strong className="text-foreground">{formatDateDDMMYYYY(pos.maturityDate) === "-" ? "Not entered" : formatDateDDMMYYYY(pos.maturityDate)}</strong></div>
                          </div>
                        </td>}

                        {/* 2. Pledged Security & Shares */}
                        <td className="p-3 border-r font-sans">
                          <div className="font-semibold text-foreground break-words">
                            {holding.securityName}
                          </div>
                          <div className="mt-1 text-[10px] text-muted-foreground">
                            {holding.assetClass || "Equity Shares"} · Market listed: {getExchangeTag(holding.exchange, holding.symbol)}
                          </div>

                          {/* Number of Shares Pledged (Highlighted) */}
                          <div className="mt-1.5 flex items-center justify-between gap-1.5 rounded-md bg-indigo-50/90 dark:bg-indigo-950/50 px-2 py-1 border border-indigo-200/80 dark:border-indigo-800/60 shadow-2xs">
                            <span className="text-[10px] text-muted-foreground font-semibold">Pledged Shares</span>
                            <span className="font-mono text-[11px] font-extrabold text-indigo-700 dark:text-indigo-300">
                              {formatINR(holding.sharesPledged, 0)} <span className="font-sans font-normal text-[10px] opacity-80">shares</span>
                            </span>
                          </div>

                          {/* Symbol & ISIN Details */}
                          <div className="mt-1.5 space-y-1 font-mono text-[10px]">
                            {holding.symbol && (
                              <div className="flex items-center gap-1.5">
                                <span className="text-muted-foreground font-sans text-[9.5px]">Scrip:</span>
                                <span className="font-bold text-foreground bg-muted/80 px-1.5 py-0.2 rounded border text-[10px]">
                                  {holding.scripCode || holding.symbol}
                                </span>
                                <Badge variant="outline" className="h-4 border-blue-500/25 bg-blue-500/5 px-1.5 py-0 text-[9px] font-bold text-blue-700 dark:text-blue-300">
                                  {getExchangeTag(holding.exchange, holding.symbol)}
                                </Badge>
                              </div>
                            )}
                            <div className="flex items-center gap-1.5 text-muted-foreground">
                              <span className="font-sans text-[9.5px]">ISIN:</span>
                              <strong className="text-foreground select-all font-semibold text-[10.5px]">
                                {holding.isin || "No ISIN entered"}
                              </strong>
                            </div>
                          </div>

                          <div className="mt-1 text-[10px] text-muted-foreground">Avg of 6M Avg: <strong className="font-mono text-foreground">{holding.avg6mAvg ? `₹${formatINR(holding.avg6mAvg, 2)}` : "—"}</strong></div>

                          <div className="mt-1.5 text-[10px] text-muted-foreground border-t border-border/50 pt-1">
                            Pledgor: <strong className="text-foreground font-medium">{holding.pledgorName}</strong>
                          </div>
                        </td>

                        {/* Current and disbursement prices with value and movement */}
                        <td className="p-3 border-r bg-indigo-50/20 dark:bg-indigo-950/10">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] text-muted-foreground">Current CMP</span>
                            <span className="flex items-center gap-1 font-bold text-indigo-600 dark:text-indigo-400">₹{formatINR(holding.currentPrice, 2)}
                            {pos.pledgedHoldings.length <= 1 && <button
                              type="button"
                              onClick={() => {
                                setQuickPricePosition(pos);
                                setQuickPriceInput(pos.currentPrice);
                              }}
                              title="Quick Update Price"
                              className="text-muted-foreground hover:text-indigo-600 p-0.5 rounded hover:bg-muted transition-colors"
                            >
                              <Pencil className="size-3" />
                            </button>}</span>
                          </div>
                          <div className="mt-1 flex justify-between gap-2 text-[10px]"><span className="text-muted-foreground">Price @ disbursement</span><span>₹{formatINR(holding.priceAtDisbursement, 2)}</span></div>
                          <div className="mt-1 flex justify-between gap-2 text-[10px]">
                            <span className="text-muted-foreground">Securities Available [CMP]</span>
                            <strong className="font-mono text-foreground font-bold">₹{formatINR(holding.sharesPledged * holding.currentPrice, 0)}</strong>
                          </div>
                          <div className="text-[9.5px] text-muted-foreground font-mono">
                            ({formatINR(holding.sharesPledged, 0)} shares × ₹{formatINR(holding.currentPrice, 2)})
                          </div>
                          <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/40 pt-1">
                            <span className="text-[9px] font-sans text-muted-foreground">{pos.pledgedHoldings.length > 1 ? "Weighted quote · " : "Quote · "}{formatQuoteTimestamp(pos.lastPriceUpdatedAt)}</span>
                            <span className={`text-[10px] font-bold ${isFalling ? "text-red-600" : "text-emerald-600"}`}>
                              {holdingPriceFallPercent > 0 ? "+" : ""}{holdingPriceFallPercent.toFixed(2)}%
                            </span>
                          </div>
                        </td>

                        {/* 9. Security Cover (**X) */}
                        {holdingIndex === 0 && <td rowSpan={pos.pledgedHoldings.length} className="p-3 text-center border-r font-bold align-middle">
                          <div className="flex flex-col items-center gap-1">
                            <span
                              className={`text-xs px-2 py-0.5 rounded font-mono font-bold ${
                                pos.status === "critical"
                                  ? "bg-red-600 text-white"
                                  : pos.status === "margin_call"
                                  ? "bg-orange-500 text-white"
                                  : pos.status === "watch"
                                  ? "bg-amber-400 text-slate-950"
                                  : "bg-emerald-600 text-white"
                              }`}
                            >
                              {pos.currentSecurityCover.toFixed(2)}x
                            </span>
                            <span className="text-[10px] font-sans text-muted-foreground font-normal">Req {pos.requiredCover.toFixed(2)}x</span>
                            <span className="text-[9px] font-sans text-muted-foreground font-normal">LTV cap {(100 / pos.requiredCover).toFixed(1)}%</span>
                            <span className="mt-1 border-t pt-1 text-[10px] font-sans font-normal text-muted-foreground">Security required<br /><strong className="font-mono text-foreground">₹{formatINR(pos.securityRequired, 0)}</strong></span>
                            <span className="border-t pt-1 text-[10px] font-sans font-normal text-muted-foreground">Security available<br /><strong className="font-mono text-foreground">₹{formatINR(pos.currentMarketValue, 0)}</strong></span>
                          </div>
                        </td>}

                        {/* Security shortfall, cash repayment and actions */}
                        {holdingIndex === 0 && <td rowSpan={pos.pledgedHoldings.length} className="p-3 align-middle">
                          <div className="space-y-2">
                            <div className="rounded-lg border border-red-200/70 bg-red-50/60 p-2 dark:border-red-900/40 dark:bg-red-950/20">
                              <div className="text-[9px] font-sans font-semibold uppercase tracking-wide text-muted-foreground">Security shortfall</div>
                              {pos.shortfallAmount > 0 ? <div className="font-bold text-red-600 dark:text-red-400">₹{formatINR(pos.shortfallAmount, 0)}</div> : <div className="text-[10px] font-semibold text-emerald-600">Covered</div>}
                            </div>
                            <div className={`rounded-lg border p-2 ${pos.cashShortfall > 0 ? "border-orange-200/70 bg-orange-50/60 dark:border-orange-900/40 dark:bg-orange-950/20" : "border-emerald-200/70 bg-emerald-50/60 dark:border-emerald-900/40 dark:bg-emerald-950/20"}`}>
                              <div className="text-[9px] font-sans font-semibold uppercase tracking-wide text-muted-foreground">Cash Shortfall</div>
                              {pos.cashShortfall > 0 ? <div className="font-bold text-red-600 dark:text-red-400">₹{formatINR(pos.cashShortfall, 0)}</div> : <div className="text-[10px] font-semibold text-emerald-600">₹0 · Within LTV</div>}
                            </div>
                          </div>
                          <div className="mt-2 flex flex-col gap-1.5 border-t pt-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setDocumentModalPosition(pos);
                                  setDocumentModalType("margin");
                                }}
                                title="Generate Margin Valuation Report"
                                className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary bg-primary/10 hover:bg-primary/20 px-2 py-1 rounded transition-colors whitespace-nowrap cursor-pointer"
                              >
                                <FileText className="size-3" />
                                Margin Report
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setDocumentModalPosition(pos);
                                  setDocumentModalType("topup");
                                }}
                                title="Generate Schedule 3 Top-Up Notice"
                                className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-1 rounded transition-colors whitespace-nowrap cursor-pointer ${
                                  pos.shortfallAmount > 0 || pos.status === "critical" || pos.status === "margin_call"
                                    ? "text-red-700 bg-red-100 hover:bg-red-200 border border-red-300 dark:bg-red-950/60 dark:text-red-300 dark:border-red-800"
                                    : "text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300"
                                }`}
                              >
                                <AlertTriangle className="size-3" />
                                Top-Up Notice
                              </button>
                            </div>
                            <div className="flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => setEditingPosition(pos)}
                                title="Edit Position"
                                className="text-muted-foreground hover:text-indigo-600 p-1 rounded hover:bg-muted transition-colors cursor-pointer"
                              >
                                <Pencil className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeletePosition(pos.id, pos.securityName)}
                                title="Delete Position"
                                className="text-muted-foreground hover:text-destructive p-1 rounded hover:bg-destructive/10 transition-colors cursor-pointer"
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </div>
                          </div>
                        </td>}
                      </tr>
                      );
                    });
                  })
                )}
              </tbody>

              {/* Totals Footer */}
              {filteredManualPositions.length > 0 && (
                <tfoot className="bg-muted/80 font-mono text-xs border-t-2 border-border font-bold">
                  <tr>
                    <td colSpan={2} className="p-3 border-r font-sans font-bold text-right">Portfolio totals</td>
                    <td className="p-3 border-r">
                      <div>MV ₹{formatINR(filteredManualPositions.reduce((sum, position) => sum + position.currentMarketValue, 0), 0)}</div>
                      <div className="mt-1 text-[10px] font-sans text-muted-foreground">Outstanding ₹{formatINR(filteredManualPositions.reduce((sum, position) => sum + position.outstandingAmount, 0), 0)} · Disbursed ₹{formatINR(filteredManualPositions.reduce((sum, position) => sum + position.disbursedAmount, 0), 0)}</div>
                    </td>
                    <td className="p-3 border-r text-center text-primary">
                      <div>{filteredManualPositions.reduce((sum, position) => sum + position.outstandingAmount, 0) > 0 ? `${(filteredManualPositions.reduce((sum, position) => sum + position.currentMarketValue, 0) / filteredManualPositions.reduce((sum, position) => sum + position.outstandingAmount, 0)).toFixed(2)}x actual` : "—"}</div>
                      <div className="mt-1 text-[10px] font-sans text-muted-foreground">Req ₹{formatINR(filteredManualPositions.reduce((sum, position) => sum + position.securityRequired, 0), 0)}</div>
                    </td>
                    <td className="p-3">
                      <div className="text-destructive">Security gap ₹{formatINR(filteredManualPositions.reduce((sum, position) => sum + position.shortfallAmount, 0), 0)}</div>
                      <div className="mt-1 text-[10px] font-sans font-semibold text-orange-700 dark:text-orange-300">Cash Shortfall ₹{formatINR(filteredManualPositions.reduce((sum, position) => sum + position.cashShortfall, 0), 0)}</div>
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </CardContent>
      </Card>
      </>}

      {/* ADD MANUAL LAS POSITION MODAL */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-hidden">
          <div className="bg-card border rounded-xl shadow-2xl max-w-2xl w-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden text-foreground animate-in fade-in zoom-in-95">
            {/* Modal Header */}
            <div className="flex shrink-0 items-center justify-between border-b px-4 py-3 sm:px-6 sm:py-4">
              <div>
                <h3 className="text-sm font-bold flex items-center gap-2 text-indigo-600 dark:text-indigo-400">
                  <Plus className="size-4" />
                  Add Manual LAS Risk Position
                </h3>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Enter loan disbursement details, pledged shares, disbursement price, and minimum required security cover.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsAddModalOpen(false)}
                className="text-muted-foreground hover:text-foreground text-sm px-2 py-1 rounded"
              >
                ✕
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
            {/* Live Calculation Preview Banner */}
            <div className="p-3 rounded-lg bg-indigo-50/60 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-xs space-y-1.5">
              <div className="flex items-center justify-between font-bold text-indigo-950 dark:text-indigo-200">
                <span className="flex items-center gap-1.5"><Sparkles className="size-3.5 text-indigo-500" /> Live Risk Metrics Preview</span>
                <span className="font-mono">Actual Cover: <strong className="text-primary">{draftCover > 0 ? `${draftCover.toFixed(2)}x` : "0.00x"}</strong> (Agreed: {draft.requiredCover}x)</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono text-[11px]">
                <div className="bg-card/80 p-1.5 rounded border">
                  <span className="text-muted-foreground block text-[10px] font-sans">Val @ Disb:</span>
                  <strong>₹{formatINR(draftDisbValue, 0)}</strong>
                </div>
                <div className="bg-card/80 p-1.5 rounded border">
                  <span className="text-muted-foreground block text-[10px] font-sans">Current Mkt Val:</span>
                  <strong className="text-indigo-600 dark:text-indigo-400">₹{formatINR(draftCurrentValue, 0)}</strong>
                </div>
                <div className="bg-card/80 p-1.5 rounded border">
                  <span className="text-muted-foreground block text-[10px] font-sans">% vs Disb Price:</span>
                  <strong className={draftPriceFall < 0 ? "text-red-600" : "text-emerald-600"}>
                    {draftPriceFall > 0
                      ? `+${draftPriceFall.toFixed(1)}% Above`
                      : draftPriceFall < 0
                      ? `${Math.abs(draftPriceFall).toFixed(1)}% Below`
                      : "0.0% (At Disb)"}
                  </strong>
                </div>
                <div className="bg-card/80 p-1.5 rounded border">
                  <span className="text-muted-foreground block text-[10px] font-sans">Margin Shortfall:</span>
                  <strong className={draftShortfall > 0 ? "text-red-600" : "text-emerald-600"}>
                    {draftShortfall > 0 ? `₹${formatINR(draftShortfall, 0)}` : "Nil"}
                  </strong>
                </div>
              </div>
            </div>

            {/* Form Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {/* Borrower Name */}
              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Borrower / Company Name *</label>
                <Input
                  value={draft.borrowerName}
                  onChange={(e) => setDraft({ ...draft, borrowerName: e.target.value })}
                  placeholder="e.g. Apex Enterprises Pvt Ltd"
                  className="h-8 text-xs"
                />
              </div>

              {/* Loan Code / Facility Code */}
              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Loan / Facility Code</label>
                <Input
                  value={draft.loanCode}
                  onChange={(e) => setDraft({ ...draft, loanCode: e.target.value })}
                  placeholder="e.g. LN-LAS-2026-001"
                  className="h-8 text-xs font-mono"
                />
              </div>

              {/* Security Name with Live Autocomplete & Live Quote Fetcher */}
              <div className="space-y-1 relative sm:col-span-2">
                <div className="flex items-center justify-between">
                  <label className="font-semibold text-muted-foreground flex items-center gap-1.5">
                    Pledged Security / Stock Name *
                    <span className="text-[10px] font-normal text-indigo-500">(Type to search or enter symbol)</span>
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleFetchDraftQuote}
                    disabled={isFetchingQuote || (!(draft.securityName || "").trim() && !(draft.symbol || "").trim() && !(draft.isin || "").trim())}
                    className="h-6 px-2 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 gap-1"
                  >
                    {isFetchingQuote ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3 text-amber-500 fill-amber-500" />}
                    ⚡ Fetch Live Quote
                  </Button>
                </div>

                <div className="relative">
                  <Input
                    value={draft.securityName}
                    onChange={(e) => handleStockNameChange(e.target.value)}
                    onFocus={() => {
                      if (stockSuggestions.length > 0) setShowStockDropdown(true);
                    }}
                    placeholder="e.g. Oriana Power, GP Eco Solutions, My Mudra, Reliance, TCS..."
                    className="h-8 text-xs pr-8"
                  />
                  {isFetchingQuote && (
                    <div className="absolute right-2.5 top-2">
                      <Loader2 className="size-4 animate-spin text-indigo-500" />
                    </div>
                  )}
                </div>

                {/* Autocomplete Dropdown */}
                {showStockDropdown && stockSuggestions.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-50 bg-popover border border-border rounded-lg shadow-xl max-h-48 overflow-y-auto divide-y divide-border/50 text-xs">
                    <div className="px-3 py-1 bg-muted/60 text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                      Matching Listed Equities & SMEs
                    </div>
                    {stockSuggestions.map((item, idx) => (
                      <button
                        key={`${item.symbol}-${idx}`}
                        type="button"
                        onClick={() => handleSelectSuggestion(item)}
                        className="w-full px-3 py-2 text-left hover:bg-accent hover:text-accent-foreground flex items-center justify-between transition-colors"
                      >
                        <div>
                          <div className="font-semibold text-foreground">{item.companyName}</div>
                          <div className="text-[10px] text-muted-foreground font-mono">
                            Symbol: <span className="text-primary font-bold">{item.symbol}</span> {item.isin ? `· ISIN: ${item.isin}` : ""}
                          </div>
                        </div>
                        <Badge variant="outline" className="text-[10px] font-mono shrink-0 ml-2">
                          Select & Fetch
                        </Badge>
                      </button>
                    ))}
                  </div>
                )}

                {/* Live Quote Result or Info Message */}
                {liveQuoteResult && (
                  <div className="mt-1.5 p-2 rounded-md bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between text-[11px] text-emerald-800 dark:text-emerald-300">
                    <div className="flex items-center gap-1.5 font-medium">
                      <span className="size-2 rounded-full bg-emerald-500 animate-pulse" />
                      <span>Live {liveQuoteResult.exchange || "NSE"} Quote:</span>
                      <strong className="font-mono text-sm">₹{formatINR(liveQuoteResult.cmp, 2)}</strong>
                      {liveQuoteResult.prevClose && (
                        <span className="text-muted-foreground text-[10px] font-normal">
                          (Prev Close: ₹{formatINR(liveQuoteResult.prevClose, 2)})
                        </span>
                      )}
                    </div>
                    {liveQuoteResult.isin && (
                      <span className="font-mono text-[10px] bg-background/60 px-1.5 py-0.5 rounded border border-emerald-500/30">
                        ISIN: {liveQuoteResult.isin}
                      </span>
                    )}
                  </div>
                )}

                {quoteError && (
                  <div className="mt-1.5 p-2 rounded-md bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                    <Info className="size-3.5 shrink-0 text-amber-500" />
                    <span>{quoteError} (You can enter Price & CMP manually).</span>
                  </div>
                )}
              </div>

              {/* Symbol / ISIN */}
              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">NSE / BSE Symbol</label>
                <Input
                  value={draft.symbol}
                  onChange={(e) => setDraft({ ...draft, symbol: e.target.value.toUpperCase() })}
                  placeholder="e.g. ORIANA, GPECO, RELIANCE"
                  className="h-8 text-xs font-mono uppercase"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">ISIN Code</label>
                <Input
                  value={draft.isin}
                  onChange={(e) => setDraft({ ...draft, isin: e.target.value.toUpperCase() })}
                  placeholder="e.g. INE0OUT01027"
                  className="h-8 text-xs font-mono uppercase"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Scrip Code</label>
                <Input value={draft.scripCode || ""} onChange={(event) => setDraft({ ...draft, scripCode: event.target.value.toUpperCase() })} placeholder="Scrip code" className="h-8 text-xs font-mono" />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Market Listed</label>
                <select
                  value={draft.exchange || ""}
                  onChange={(event) => setDraft({ ...draft, exchange: event.target.value })}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="">Select market</option>
                  <option value="NSE">NSE</option>
                  <option value="BSE">BSE</option>
                  <option value="Other">Other</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Asset Class Category</label>
                <select value={draft.assetClass || "Equity Shares"} onChange={(event) => setDraft({ ...draft, assetClass: event.target.value })} className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs">
                  <option value="Equity Shares">Equity Shares</option><option value="AIF">AIF</option><option value="Bonds">Bonds</option><option value="Mutual Funds">Mutual Funds</option><option value="Others">Others</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Avg of 6M Avg (₹)</label>
                <Input type="number" min="0" step="0.01" value={draft.avg6mAvg ?? ""} onChange={(event) => setDraft({ ...draft, avg6mAvg: Number(event.target.value) || null })} className="h-8 text-xs font-mono" />
              </div>

              {/* Shares Pledged */}
              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Shares Pledged (Quantity) *</label>
                <Input
                  type="number"
                  value={draft.sharesPledged || ""}
                  onChange={(e) => setDraft({ ...draft, sharesPledged: Number(e.target.value) || 0 })}
                  placeholder="e.g. 50000"
                  className="h-8 text-xs font-mono font-bold"
                />
              </div>

              {/* Price @ Disbursement */}
              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Price @ Disbursement (₹) *</label>
                <Input
                  type="number"
                  value={draft.priceAtDisbursement || ""}
                  onChange={(e) => {
                    const p = Number(e.target.value) || 0;
                    setDraft({
                      ...draft,
                      priceAtDisbursement: p,
                      currentPrice: draft.currentPrice === 0 ? p : draft.currentPrice,
                    });
                  }}
                  placeholder="e.g. 2450.00"
                  className="h-8 text-xs font-mono font-bold"
                />
              </div>

              {/* Current Market Price (CMP) */}
              <div className="space-y-1">
                <label className="font-semibold text-indigo-600 dark:text-indigo-400 flex items-center justify-between">
                  <span>Current Market Price (CMP ₹)</span>
                  <span className="text-[10px] font-normal text-muted-foreground">(Auto-fetched or manual)</span>
                </label>
                <Input
                  type="number"
                  value={draft.currentPrice || ""}
                  onChange={(e) => setDraft({ ...draft, currentPrice: Number(e.target.value) || 0 })}
                  placeholder="e.g. 2100.00"
                  className="h-8 text-xs font-mono font-bold border-indigo-400/50 bg-indigo-50/20 dark:bg-indigo-950/20"
                />
              </div>

              {/* Disbursement Date */}
              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Date of Disbursement</label>
                <Input
                  type="date"
                  value={draft.disbursementDate}
                  onChange={(e) => setDraft({ ...draft, disbursementDate: e.target.value })}
                  className="h-8 text-xs font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Maturity Date</label>
                <Input
                  type="date"
                  value={draft.maturityDate || ""}
                  onChange={(e) => setDraft({ ...draft, maturityDate: e.target.value })}
                  className="h-8 text-xs font-mono"
                />
              </div>

              {/* Outstanding Amount */}
              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Outstanding Amount (₹) *</label>
                <Input
                  type="number"
                  value={draft.outstandingAmount || ""}
                  onChange={(e) => setDraft({ ...draft, outstandingAmount: Number(e.target.value) || 0 })}
                  placeholder="Current loan balance"
                  className="h-8 text-xs font-mono font-bold text-indigo-600"
                />
              </div>

              {/* Original Disbursed Amount */}
              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Disbursed Amount (₹)</label>
                <Input
                  type="number"
                  value={draft.disbursedAmount || ""}
                  onChange={(e) => setDraft({ ...draft, disbursedAmount: Number(e.target.value) || 0 })}
                  placeholder="Original amount paid out"
                  className="h-8 text-xs font-mono font-bold"
                />
              </div>

              {/* Security Cover Required (**X) */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="font-semibold text-muted-foreground">Security Cover Required (**X)</label>
                  <div className="flex items-center gap-1">
                    {[2.0, 2.5, 3.0, 3.5, 4.0, 5.0].map((cov) => (
                      <button
                        key={cov}
                        type="button"
                        onClick={() => setDraft({ ...draft, requiredCover: cov })}
                        className={`text-[10px] px-1.5 py-0.5 rounded border transition-colors ${
                          draft.requiredCover === cov
                            ? "bg-indigo-600 text-white font-bold border-indigo-600 shadow-xs"
                            : "bg-muted/60 text-muted-foreground hover:bg-muted"
                        }`}
                      >
                        {cov}x
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={draft.requiredCover}
                    onChange={(e) => setDraft({ ...draft, requiredCover: Number(e.target.value) || 3.5 })}
                    className="h-8 w-full rounded-md border border-input bg-background px-3 text-xs font-medium"
                  >
                    <option value={1.5}>1.50x (66.6% LTV)</option>
                    <option value={1.75}>1.75x (57.1% LTV)</option>
                    <option value={2.0}>2.00x (50.0% LTV)</option>
                    <option value={2.25}>2.25x (44.4% LTV)</option>
                    <option value={2.5}>2.50x (40.0% LTV)</option>
                    <option value={3.0}>3.00x (33.3% LTV)</option>
                    <option value={3.5}>3.50x (28.6% LTV)</option>
                    <option value={4.0}>4.00x (25.0% LTV)</option>
                    <option value={4.5}>4.50x (22.2% LTV)</option>
                    <option value={5.0}>5.00x (20.0% LTV)</option>
                  </select>
                  <div className="relative">
                    <Input
                      type="number"
                      step="0.1"
                      min="1"
                      value={draft.requiredCover || ""}
                      onChange={(e) => setDraft({ ...draft, requiredCover: Number(e.target.value) || 0 })}
                      placeholder="Custom e.g. 3.5"
                      className="h-8 text-xs font-mono font-bold pr-6"
                    />
                    <span className="absolute right-2.5 top-2 text-[11px] font-bold text-muted-foreground">x</span>
                  </div>
                </div>
              </div>

              {/* Pledgor Name */}
              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Primary Pledgor Name / Entity *</label>
                <Input
                  value={draft.pledgorName}
                  onChange={(e) => setDraft({ ...draft, pledgorName: e.target.value })}
                  placeholder="e.g. Promoter / Security Provider name"
                  className="h-8 text-xs"
                />
              </div>

              <div className="sm:col-span-2 rounded-lg border bg-muted/20 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold">Additional Pledgors & Securities</p>
                    <p className="text-[10px] text-muted-foreground">{draftPledges.length} pledge line{draftPledges.length === 1 ? "" : "s"} · {formatINR(draftTotalShares)} total shares · each row records the pledgor, security and quantity.</p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 text-[11px]"
                    onClick={() => setAdditionalPledges((rows) => [...rows, {
                      id: `additional_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                      pledgorName: "",
                      securityName: draft.securityName,
                      assetClass: draft.assetClass || "Equity Shares",
                      isin: draft.isin || "",
                      symbol: draft.symbol || "",
                      exchange: draft.exchange || "",
                      avg6mAvg: draft.avg6mAvg ?? null,
                      sharesPledged: 0,
                      priceAtDisbursement: draft.priceAtDisbursement,
                      currentPrice: draft.currentPrice || draft.priceAtDisbursement,
                    }])}
                  >
                    <Plus className="size-3" /> Add pledgor / security
                  </Button>
                </div>
                {additionalPledges.map((holding, index) => (
                  <div key={holding.id} className="rounded-md border bg-card p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-muted-foreground">Additional pledge {index + 1}</span>
                      <button type="button" onClick={() => {
                        setAdditionalPledges((rows) => rows.filter((row) => row.id !== holding.id));
                        setAdditionalDropdownId((activeId) => activeId === holding.id ? null : activeId);
                      }} className="text-destructive hover:text-destructive/80" aria-label={`Remove pledge ${index + 1}`}><Trash2 className="size-3.5" /></button>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Input value={holding.pledgorName} onChange={(event) => updateAdditionalPledge(holding.id, { pledgorName: event.target.value })} placeholder="Pledgor name / entity *" className="h-8 text-xs" />
                      <div className="relative space-y-1">
                        <div className="flex gap-1">
                          <Input value={holding.securityName} onChange={(event) => handleAdditionalSecurityNameChange(holding.id, event.target.value)} onFocus={() => {
                            if (additionalSearchResults[holding.id]?.length) setAdditionalDropdownId(holding.id);
                          }} placeholder="Pledged security / search name *" className="h-8 min-w-0 text-xs" />
                          <Button type="button" variant="outline" size="sm" onClick={() => void fetchAdditionalPledgeQuote(holding.id)} disabled={Boolean(additionalQuoteLoading[holding.id]) || !(holding.securityName.trim() || holding.symbol.trim() || holding.isin.trim())} className="h-8 shrink-0 gap-1 px-2 text-[10px]">
                            {additionalQuoteLoading[holding.id] ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3 text-amber-500 fill-amber-500" />}
                            Fetch CMP
                          </Button>
                        </div>
                        {additionalDropdownId === holding.id && Boolean(additionalSearchResults[holding.id]?.length) && (
                          <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-40 overflow-y-auto rounded-lg border bg-popover text-xs shadow-xl">
                            {additionalSearchResults[holding.id].map((item, suggestionIndex) => (
                              <button key={`${item.symbol}-${suggestionIndex}`} type="button" onClick={() => selectAdditionalSecurity(holding.id, item)} className="flex w-full items-center justify-between gap-2 border-b px-2.5 py-2 text-left last:border-0 hover:bg-accent">
                                <span className="min-w-0"><span className="block truncate font-semibold">{item.companyName}</span><span className="font-mono text-[10px] text-muted-foreground">{item.symbol}{item.isin ? ` · ${item.isin}` : ""}</span></span>
                                <span className="shrink-0 text-[9px] font-semibold text-primary">Select &amp; fetch</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <Input value={holding.symbol} onChange={(event) => updateAdditionalPledge(holding.id, { symbol: event.target.value.toUpperCase() })} placeholder="Exchange symbol" className="h-8 text-xs font-mono" />
                      <Input value={holding.scripCode || ""} onChange={(event) => updateAdditionalPledge(holding.id, { scripCode: event.target.value.toUpperCase() })} placeholder="Scrip code" className="h-8 text-xs font-mono" />
                      <div className="flex gap-1">
                        <Input value={holding.isin} onChange={(event) => updateAdditionalPledge(holding.id, { isin: event.target.value.toUpperCase() })} placeholder="ISIN" className="h-8 min-w-0 text-xs font-mono" />
                        <Button type="button" variant="outline" size="sm" onClick={() => void resolveAdditionalSecurityIsin(holding.id)} disabled={Boolean(additionalLookupLoading[holding.id]) || !(holding.isin.trim() || holding.symbol.trim() || holding.securityName.trim())} className="h-8 shrink-0 gap-1 px-2 text-[10px]">
                          {additionalLookupLoading[holding.id] ? <Loader2 className="size-3 animate-spin" /> : <Search className="size-3" />}
                          Find ISIN
                        </Button>
                      </div>
                      <select value={holding.assetClass || "Equity Shares"} onChange={(event) => updateAdditionalPledge(holding.id, { assetClass: event.target.value })} className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs">
                        <option value="Equity Shares">Equity Shares</option><option value="AIF">AIF</option><option value="Bonds">Bonds</option><option value="Mutual Funds">Mutual Funds</option><option value="Others">Others</option>
                      </select>
                      <select value={holding.exchange || ""} onChange={(event) => updateAdditionalPledge(holding.id, { exchange: event.target.value })} className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs">
                        <option value="">Select market</option>
                        <option value="NSE">NSE</option>
                        <option value="BSE">BSE</option>
                        <option value="Other">Other</option>
                      </select>
                      <Input type="number" min="0" step="0.01" value={holding.avg6mAvg ?? ""} onChange={(event) => updateAdditionalPledge(holding.id, { avg6mAvg: Number(event.target.value) || null })} placeholder="Avg of 6M Avg (₹)" className="h-8 text-xs font-mono" />
                      <Input type="number" min="1" value={holding.sharesPledged || ""} onChange={(event) => updateAdditionalPledge(holding.id, { sharesPledged: Number(event.target.value) || 0 })} placeholder="Shares pledged *" className="h-8 text-xs font-mono" />
                      <Input type="number" min="0.01" step="0.01" value={holding.priceAtDisbursement || ""} onChange={(event) => updateAdditionalPledge(holding.id, { priceAtDisbursement: Number(event.target.value) || 0 })} placeholder="Price at disbursement (₹) *" className="h-8 text-xs font-mono" />
                      <Input type="number" min="0.01" step="0.01" value={holding.currentPrice || ""} onChange={(event) => updateAdditionalPledge(holding.id, { currentPrice: Number(event.target.value) || 0 })} placeholder="Current CMP (₹)" className="h-8 text-xs font-mono" />
                      <div className="sm:col-span-2">
                        {additionalQuoteResults[holding.id] && <p className="flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[10px] text-emerald-800 dark:text-emerald-300"><CheckCircle2 className="size-3 shrink-0" /> Live {additionalQuoteResults[holding.id]?.exchange || "NSE"} CMP: <strong>₹{formatINR(additionalQuoteResults[holding.id]!.cmp, 2)}</strong>{additionalQuoteResults[holding.id]?.isin && <span className="font-mono">· ISIN {additionalQuoteResults[holding.id]?.isin}</span>}</p>}
                        {additionalQuoteErrors[holding.id] && <p className="mt-1 text-[10px] text-amber-700 dark:text-amber-300">{additionalQuoteErrors[holding.id]}</p>}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Remarks */}
              <div className="space-y-1 sm:col-span-2">
                <label className="font-semibold text-muted-foreground">Remarks / Monitoring Notes</label>
                <Input
                  value={draft.remarks}
                  onChange={(e) => setDraft({ ...draft, remarks: e.target.value })}
                  placeholder="e.g. Quarterly review scheduled"
                  className="h-8 text-xs"
                />
              </div>
            </div>
            </div>

            {/* Modal Footer */}
            <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-card px-4 py-3 sm:px-6">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsAddModalOpen(false)}
                className="h-8 text-xs"
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleAddPosition}
                disabled={isPending}
                className="bg-indigo-600 hover:bg-indigo-500 text-white h-8 text-xs font-semibold gap-1.5 shadow-sm"
              >
                {isPending ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
                Save & Calculate Risk
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* QUICK PRICE UPDATE & STRESS SIMULATOR MODAL */}
      {quickPricePosition && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-hidden">
          <div className="bg-card border rounded-xl shadow-2xl max-w-md w-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] overflow-y-auto p-4 sm:p-5 space-y-4 text-foreground animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between border-b pb-2.5">
              <div>
                <h3 className="text-sm font-bold text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                  <TrendingDown className="size-4" />
                  Update CMP / Stress Simulator
                </h3>
                <p className="text-[11px] text-muted-foreground mt-0.5">{quickPricePosition.securityName} ({quickPricePosition.borrowerName})</p>
              </div>
              <button type="button" onClick={() => setQuickPricePosition(null)} className="text-muted-foreground hover:text-foreground">✕</button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2 bg-muted/40 p-2.5 rounded font-mono text-[11px]">
                <div>
                  <span className="text-muted-foreground text-[10px] block font-sans">Price @ Disb:</span>
                  <strong>₹{formatINR(quickPricePosition.priceAtDisbursement, 2)}</strong>
                </div>
                <div>
                  <span className="text-muted-foreground text-[10px] block font-sans">Shares:</span>
                  <strong>{formatINR(quickPricePosition.sharesPledged)}</strong>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">Enter Current Market Price (₹):</label>
                <Input
                  type="number"
                  value={quickPriceInput || ""}
                  onChange={(e) => setQuickPriceInput(Number(e.target.value) || 0)}
                  className="h-9 text-sm font-mono font-bold"
                />
              </div>

              {/* Stress Simulator Quick Drop Buttons */}
              <div className="space-y-1">
                <span className="text-[10px] text-muted-foreground font-semibold uppercase">Simulate Price Drops:</span>
                <div className="grid grid-cols-4 gap-1.5">
                  {[10, 20, 30, 40].map((drop) => {
                    const simPrice = Math.round(quickPricePosition.priceAtDisbursement * (1 - drop / 100) * 100) / 100;
                    return (
                      <button
                        key={drop}
                        type="button"
                        onClick={() => setQuickPriceInput(simPrice)}
                        className="py-1 px-1.5 rounded bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-300 border border-red-500/20 text-[10px] font-mono font-semibold"
                      >
                        -{drop}% (₹{simPrice})
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Live Outcome Calculation */}
              {quickPriceInput > 0 && (
                <div className="p-2.5 rounded bg-indigo-50/50 dark:bg-indigo-950/30 border text-[11px] font-mono space-y-1">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground font-sans">% vs Disb Price:</span>
                    <strong className={quickPriceInput < quickPricePosition.priceAtDisbursement ? "text-red-600" : "text-emerald-600"}>
                      {quickPriceInput > quickPricePosition.priceAtDisbursement
                        ? `+${(((quickPriceInput - quickPricePosition.priceAtDisbursement) / quickPricePosition.priceAtDisbursement) * 100).toFixed(2)}% Above`
                        : quickPriceInput < quickPricePosition.priceAtDisbursement
                        ? `${Math.abs(((quickPriceInput - quickPricePosition.priceAtDisbursement) / quickPricePosition.priceAtDisbursement) * 100).toFixed(2)}% Below`
                        : "0.00% (At Disb)"}
                    </strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground font-sans">Updated Cover:</span>
                    <strong>{quickPricePosition.outstandingAmount > 0 ? `${((quickPricePosition.sharesPledged * quickPriceInput) / quickPricePosition.outstandingAmount).toFixed(2)}x` : "—"}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground font-sans">Shortfall:</span>
                    <strong className="text-destructive">
                      ₹{formatINR(Math.max(0, quickPricePosition.securityRequired - (quickPricePosition.sharesPledged * quickPriceInput)), 0)}
                    </strong>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t pt-3">
              <Button type="button" variant="outline" size="sm" onClick={() => setQuickPricePosition(null)} className="h-8 text-xs">
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleSaveQuickPrice}
                disabled={isPending || quickPriceInput <= 0}
                className="bg-indigo-600 hover:bg-indigo-500 text-white h-8 text-xs font-semibold"
              >
                {isPending ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
                Apply & Update
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* EDIT POSITION DETAILS MODAL */}
      {editingPosition && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-hidden">
          <div className="bg-card border rounded-xl shadow-2xl max-w-4xl w-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden text-foreground animate-in fade-in zoom-in-95">
            <div className="flex shrink-0 items-center justify-between border-b px-4 py-3 sm:px-6 sm:py-4">
              <div>
                <h3 className="text-sm font-bold flex items-center gap-2 text-indigo-600 dark:text-indigo-400">
                  <Pencil className="size-4" />
                  Edit LAS Position Details
                </h3>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Update pledged securities, facility dates, and loan amounts.
                </p>
              </div>
              <button type="button" onClick={() => setEditingPosition(null)} className="text-muted-foreground hover:text-foreground">✕</button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
            {editingPosition.pledgedHoldings.length > 1 && <section className="space-y-2 rounded-lg border bg-muted/20 p-3">
              <div className="flex items-center justify-between gap-2">
                <div><p className="text-xs font-bold">Pledgors & pledged securities</p><p className="text-[10px] text-muted-foreground">Edit each pledgor-to-security allocation. Loan level terms remain below.</p></div>
                <Button type="button" variant="outline" size="sm" className="h-7 gap-1 text-[11px]" onClick={() => setEditingPosition({ ...editingPosition, pledgedHoldings: [...editingPosition.pledgedHoldings, { id: `holding_${Date.now()}`, pledgorName: "", securityName: "", isin: "", symbol: "", sharesPledged: 0, priceAtDisbursement: 0, currentPrice: 0 }] })}><Plus className="size-3" /> Add line</Button>
              </div>
              {editingPosition.pledgedHoldings.map((holding, index) => <div key={holding.id} className="grid gap-2 rounded-md border bg-card p-2 sm:grid-cols-2">
                <div className="flex items-center justify-between sm:col-span-2"><span className="text-[10px] font-semibold text-muted-foreground">Pledge line {index + 1}</span><button type="button" disabled={editingPosition.pledgedHoldings.length <= 1} onClick={() => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.filter((_, rowIndex) => rowIndex !== index) })} className="text-destructive disabled:opacity-40" aria-label={`Remove pledge line ${index + 1}`}><Trash2 className="size-3.5" /></button></div>
                <Input value={holding.pledgorName} onChange={(event) => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.map((row, rowIndex) => rowIndex === index ? { ...row, pledgorName: event.target.value } : row) })} placeholder="Pledgor name *" className="h-8 text-xs" />
                <Input value={holding.securityName} onChange={(event) => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.map((row, rowIndex) => rowIndex === index ? { ...row, securityName: event.target.value } : row) })} placeholder="Security name *" className="h-8 text-xs" />
                <Input value={holding.symbol} onChange={(event) => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.map((row, rowIndex) => rowIndex === index ? { ...row, symbol: event.target.value.toUpperCase() } : row) })} placeholder="Symbol" className="h-8 text-xs font-mono" />
                <Input value={holding.scripCode || ""} onChange={(event) => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.map((row, rowIndex) => rowIndex === index ? { ...row, scripCode: event.target.value.toUpperCase() } : row) })} placeholder="Scrip code" className="h-8 text-xs font-mono" />
                <select value={holding.assetClass || "Equity Shares"} onChange={(event) => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.map((row, rowIndex) => rowIndex === index ? { ...row, assetClass: event.target.value } : row) })} className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs">
                  <option value="Equity Shares">Equity Shares</option><option value="AIF">AIF</option><option value="Bonds">Bonds</option><option value="Mutual Funds">Mutual Funds</option><option value="Others">Others</option>
                </select>
                <select value={holding.exchange || ""} onChange={(event) => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.map((row, rowIndex) => rowIndex === index ? { ...row, exchange: event.target.value } : row) })} className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs">
                  <option value="">Select market</option>
                  <option value="NSE">NSE</option>
                  <option value="BSE">BSE</option>
                  <option value="Other">Other</option>
                </select>
                <Input type="number" min="0" step="0.01" value={holding.avg6mAvg ?? ""} onChange={(event) => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.map((row, rowIndex) => rowIndex === index ? { ...row, avg6mAvg: Number(event.target.value) || null } : row) })} placeholder="Avg of 6M Avg (₹)" className="h-8 text-xs font-mono" />
                <Input value={holding.isin} onChange={(event) => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.map((row, rowIndex) => rowIndex === index ? { ...row, isin: event.target.value.toUpperCase() } : row) })} placeholder="ISIN" className="h-8 text-xs font-mono" />
                <Input type="number" min="1" value={holding.sharesPledged || ""} onChange={(event) => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.map((row, rowIndex) => rowIndex === index ? { ...row, sharesPledged: Number(event.target.value) || 0 } : row) })} placeholder="Shares pledged *" className="h-8 text-xs font-mono" />
                <Input type="number" min="0.01" step="0.01" value={holding.priceAtDisbursement || ""} onChange={(event) => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.map((row, rowIndex) => rowIndex === index ? { ...row, priceAtDisbursement: Number(event.target.value) || 0 } : row) })} placeholder="Price at disbursement (₹) *" className="h-8 text-xs font-mono" />
                <Input type="number" min="0.01" step="0.01" value={holding.currentPrice || ""} onChange={(event) => setEditingPosition({ ...editingPosition, pledgedHoldings: editingPosition.pledgedHoldings.map((row, rowIndex) => rowIndex === index ? { ...row, currentPrice: Number(event.target.value) || 0 } : row) })} placeholder="Current CMP (₹)" className="h-8 text-xs font-mono sm:col-span-2" />
              </div>)}
            </section>}

            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Borrower Name</label>
                <Input
                  value={editingPosition.borrowerName}
                  onChange={(e) => setEditingPosition({ ...editingPosition, borrowerName: e.target.value })}
                  className="h-8 text-xs"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Loan Code</label>
                <Input
                  value={editingPosition.loanCode}
                  onChange={(e) => setEditingPosition({ ...editingPosition, loanCode: e.target.value })}
                  className="h-8 text-xs font-mono"
                />
              </div>

              <div className="space-y-1 sm:col-span-2">
                <div className="flex items-center justify-between">
                  <label className="font-semibold text-muted-foreground">Security / Stock Name</label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleFetchEditQuote}
                    disabled={editingPosition.pledgedHoldings.length > 1 || editIsFetchingQuote || (!(editingPosition.securityName || "").trim() && !(editingPosition.symbol || "").trim() && !(editingPosition.isin || "").trim())}
                    className="h-6 px-2 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 gap-1"
                  >
                    {editIsFetchingQuote ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3 text-amber-500 fill-amber-500" />}
                    ⚡ Fetch Live Quote
                  </Button>
                </div>
                <Input
                  value={editingPosition.securityName}
                  onChange={(e) => setEditingPosition({ ...editingPosition, securityName: e.target.value })}
                  disabled={editingPosition.pledgedHoldings.length > 1}
                  className="h-8 text-xs"
                />

                {editQuoteResult && (
                  <div className="mt-1.5 p-2 rounded-md bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between text-[11px] text-emerald-800 dark:text-emerald-300">
                    <div className="flex items-center gap-1.5 font-medium">
                      <span className="size-2 rounded-full bg-emerald-500 animate-pulse" />
                      <span>Live {editQuoteResult.exchange || "NSE"} Quote:</span>
                      <strong className="font-mono text-sm">₹{formatINR(editQuoteResult.cmp, 2)}</strong>
                    </div>
                    {editQuoteResult.isin && (
                      <span className="font-mono text-[10px] bg-background/60 px-1.5 py-0.5 rounded border border-emerald-500/30">
                        ISIN: {editQuoteResult.isin}
                      </span>
                    )}
                  </div>
                )}

                {editQuoteError && (
                  <div className="mt-1.5 p-2 rounded-md bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                    <Info className="size-3.5 shrink-0 text-amber-500" />
                    <span>{editQuoteError}</span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="font-semibold text-muted-foreground">NSE / BSE Symbol</label>
                  <Input
                    value={editingPosition.symbol}
                    onChange={(e) => setEditingPosition({ ...editingPosition, symbol: e.target.value.toUpperCase() })}
                    disabled={editingPosition.pledgedHoldings.length > 1}
                    className="h-8 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-muted-foreground">ISIN</label>
                  <Input
                    value={editingPosition.isin}
                    onChange={(e) => setEditingPosition({ ...editingPosition, isin: e.target.value.toUpperCase() })}
                    disabled={editingPosition.pledgedHoldings.length > 1}
                    className="h-8 text-xs font-mono"
                  />
                </div>
              </div>

              {editingPosition.pledgedHoldings.length <= 1 && <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Market Listed</label>
                <select value={editingPosition.exchange || ""} onChange={(event) => setEditingPosition({ ...editingPosition, exchange: event.target.value, pledgedHoldings: editingPosition.pledgedHoldings.map((holding) => ({ ...holding, exchange: event.target.value })) })} className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs">
                  <option value="">Select market</option>
                  <option value="NSE">NSE</option>
                  <option value="BSE">BSE</option>
                  <option value="Other">Other</option>
                </select>
              </div>}

              {editingPosition.pledgedHoldings.length <= 1 && <>
                <div className="space-y-1">
                  <label className="font-semibold text-muted-foreground">Asset Class Category</label>
                  <select value={editingPosition.assetClass || "Equity Shares"} onChange={(event) => setEditingPosition({ ...editingPosition, assetClass: event.target.value, pledgedHoldings: editingPosition.pledgedHoldings.map((holding) => ({ ...holding, assetClass: event.target.value })) })} className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs">
                    <option value="Equity Shares">Equity Shares</option><option value="AIF">AIF</option><option value="Bonds">Bonds</option><option value="Mutual Funds">Mutual Funds</option><option value="Others">Others</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-muted-foreground">Scrip Code</label>
                  <Input value={editingPosition.scripCode || ""} onChange={(event) => setEditingPosition({ ...editingPosition, scripCode: event.target.value.toUpperCase(), pledgedHoldings: editingPosition.pledgedHoldings.map((holding) => ({ ...holding, scripCode: event.target.value.toUpperCase() })) })} className="h-8 text-xs font-mono" />
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-muted-foreground">Avg of 6M Avg (₹)</label>
                  <Input type="number" min="0" step="0.01" value={editingPosition.avg6mAvg ?? ""} onChange={(event) => setEditingPosition({ ...editingPosition, avg6mAvg: Number(event.target.value) || null, pledgedHoldings: editingPosition.pledgedHoldings.map((holding) => ({ ...holding, avg6mAvg: Number(event.target.value) || null })) })} className="h-8 text-xs font-mono" />
                </div>
              </>}

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Shares Pledged</label>
                <Input
                  type="number"
                  value={editingPosition.sharesPledged || ""}
                  onChange={(e) => setEditingPosition({ ...editingPosition, sharesPledged: Number(e.target.value) || 0 })}
                  disabled={editingPosition.pledgedHoldings.length > 1}
                  className="h-8 text-xs font-mono font-bold"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Price @ Disbursement (₹)</label>
                <Input
                  type="number"
                  value={editingPosition.priceAtDisbursement || ""}
                  onChange={(e) => setEditingPosition({ ...editingPosition, priceAtDisbursement: Number(e.target.value) || 0 })}
                  disabled={editingPosition.pledgedHoldings.length > 1}
                  className="h-8 text-xs font-mono font-bold"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-indigo-600 dark:text-indigo-400">Current CMP (₹)</label>
                <Input
                  type="number"
                  value={editingPosition.currentPrice || ""}
                  onChange={(e) => setEditingPosition({ ...editingPosition, currentPrice: Number(e.target.value) || 0 })}
                  disabled={editingPosition.pledgedHoldings.length > 1}
                  className="h-8 text-xs font-mono font-bold border-indigo-400/50 bg-indigo-50/20 dark:bg-indigo-950/20"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Disbursement Date</label>
                <Input
                  type="date"
                  value={editingPosition.disbursementDate}
                  onChange={(e) => setEditingPosition({ ...editingPosition, disbursementDate: e.target.value })}
                  className="h-8 text-xs font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Maturity Date</label>
                <Input
                  type="date"
                  value={editingPosition.maturityDate || ""}
                  onChange={(e) => setEditingPosition({ ...editingPosition, maturityDate: e.target.value })}
                  className="h-8 text-xs font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Outstanding Amount (₹)</label>
                <Input
                  type="number"
                  value={editingPosition.outstandingAmount || ""}
                  onChange={(e) => setEditingPosition({ ...editingPosition, outstandingAmount: Number(e.target.value) || 0 })}
                  className="h-8 text-xs font-mono font-bold text-indigo-600"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-muted-foreground">Disbursed Amount (₹)</label>
                <Input
                  type="number"
                  value={editingPosition.disbursedAmount || ""}
                  onChange={(e) => setEditingPosition({ ...editingPosition, disbursedAmount: Number(e.target.value) || 0 })}
                  className="h-8 text-xs font-mono font-bold"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="font-semibold text-muted-foreground">Security Cover Required (**X)</label>
                  <div className="flex items-center gap-1">
                    {[2.0, 2.5, 3.0, 3.5, 4.0, 5.0].map((cov) => (
                      <button
                        key={cov}
                        type="button"
                        onClick={() => setEditingPosition({ ...editingPosition, requiredCover: cov })}
                        className={`text-[10px] px-1.5 py-0.5 rounded border transition-colors ${
                          editingPosition.requiredCover === cov
                            ? "bg-indigo-600 text-white font-bold border-indigo-600 shadow-xs"
                            : "bg-muted/60 text-muted-foreground hover:bg-muted"
                        }`}
                      >
                        {cov}x
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={editingPosition.requiredCover}
                    onChange={(e) => setEditingPosition({ ...editingPosition, requiredCover: Number(e.target.value) || 3.5 })}
                    className="h-8 w-full rounded-md border border-input bg-background px-3 text-xs font-medium"
                  >
                    <option value={1.5}>1.50x (66.6% LTV)</option>
                    <option value={1.75}>1.75x (57.1% LTV)</option>
                    <option value={2.0}>2.00x (50.0% LTV)</option>
                    <option value={2.25}>2.25x (44.4% LTV)</option>
                    <option value={2.5}>2.50x (40.0% LTV)</option>
                    <option value={3.0}>3.00x (33.3% LTV)</option>
                    <option value={3.5}>3.50x (28.6% LTV)</option>
                    <option value={4.0}>4.00x (25.0% LTV)</option>
                    <option value={4.5}>4.50x (22.2% LTV)</option>
                    <option value={5.0}>5.00x (20.0% LTV)</option>
                  </select>
                  <div className="relative">
                    <Input
                      type="number"
                      step="0.1"
                      min="1"
                      value={editingPosition.requiredCover || ""}
                      onChange={(e) => setEditingPosition({ ...editingPosition, requiredCover: Number(e.target.value) || 0 })}
                      placeholder="Custom e.g. 3.5"
                      className="h-8 text-xs font-mono font-bold pr-6"
                    />
                    <span className="absolute right-2.5 top-2 text-[11px] font-bold text-muted-foreground">x</span>
                  </div>
                </div>
              </div>
            </div>

            </div>

            <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-card px-4 py-3 sm:px-6">
              <Button type="button" variant="outline" size="sm" onClick={() => setEditingPosition(null)} className="h-8 text-xs">
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleUpdatePosition}
                disabled={isPending}
                className="bg-indigo-600 hover:bg-indigo-500 text-white h-8 text-xs font-semibold gap-1.5 shadow-sm"
              >
                {isPending ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
                Save Changes
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* LAS STATUTORY DOCUMENT GENERATION MODAL */}
      {documentModalPosition && (
        <LASDocumentModal
          isOpen={Boolean(documentModalPosition)}
          onClose={() => setDocumentModalPosition(null)}
          position={documentModalPosition}
          defaultDocType={documentModalType}
        />
      )}
    </div>
  );
}
