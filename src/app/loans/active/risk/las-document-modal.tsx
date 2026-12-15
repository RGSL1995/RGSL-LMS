"use client";

import { useState } from "react";
import { AlertTriangle, FileText, Printer, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ManualLASPosition } from "./actions";

function formatINR(amount: number, decimals = 0): string {
  return new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(amount || 0);
}

export function LASDocumentModal({
  isOpen,
  onClose,
  position,
  defaultDocType = "margin",
}: {
  isOpen: boolean;
  onClose: () => void;
  position: ManualLASPosition;
  defaultDocType?: "margin" | "topup";
}) {
  const [docType, setDocType] = useState<"margin" | "topup">(defaultDocType);

  if (!isOpen) return null;

  const isTopUp = docType === "topup";
  const today = new Date().toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border bg-card text-foreground shadow-2xl">
        <div className="flex items-center justify-between border-b px-5 py-3">
          <div className="flex items-center gap-2">
            {isTopUp ? (
              <AlertTriangle className="size-4 text-red-600" />
            ) : (
              <FileText className="size-4 text-primary" />
            )}
            <h3 className="text-sm font-bold">
              {isTopUp ? "Schedule 3 Top-Up Notice" : "Margin Valuation Report"}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg border bg-muted/40 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setDocType("margin")}
                className={`rounded-md px-2.5 py-1 font-medium ${!isTopUp ? "bg-background shadow-2xs" : "text-muted-foreground"}`}
              >
                Margin Report
              </button>
              <button
                type="button"
                onClick={() => setDocType("topup")}
                className={`rounded-md px-2.5 py-1 font-medium ${isTopUp ? "bg-background shadow-2xs" : "text-muted-foreground"}`}
              >
                Top-Up Notice
              </button>
            </div>
            <button type="button" onClick={onClose} className="rounded p-1 text-muted-foreground hover:text-foreground">
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-6 text-xs leading-relaxed">
          <div className="flex items-start justify-between border-b pb-4">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Loan Against Securities · Statutory Statement
              </p>
              <h4 className="mt-1 text-base font-bold">
                {isTopUp ? "NOTICE FOR MARGIN TOP-UP / CASH SHORTFALL" : "COLLATERAL MARGIN VALUATION REPORT"}
              </h4>
            </div>
            <div className="text-right font-mono text-[11px] text-muted-foreground">
              <div>Date: {today}</div>
              <div>Facility: {position.loanCode || "—"}</div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/20 p-3">
            <div>
              <span className="text-[10px] text-muted-foreground">Borrower</span>
              <p className="font-semibold">{position.borrowerName}</p>
            </div>
            <div>
              <span className="text-[10px] text-muted-foreground">Pledgor(s)</span>
              <p className="font-semibold">{position.pledgorName || "—"}</p>
            </div>
            <div>
              <span className="text-[10px] text-muted-foreground">Outstanding Exposure</span>
              <p className="font-mono font-bold">₹{formatINR(position.outstandingAmount)}</p>
            </div>
            <div>
              <span className="text-[10px] text-muted-foreground">Current Collateral Value</span>
              <p className="font-mono font-bold">₹{formatINR(position.currentMarketValue)}</p>
            </div>
            <div>
              <span className="text-[10px] text-muted-foreground">Actual Cover vs Required</span>
              <p className="font-mono font-bold">
                {position.currentSecurityCover.toFixed(2)}x / {position.requiredCover.toFixed(2)}x
              </p>
            </div>
            <div>
              <span className="text-[10px] text-muted-foreground">Cash Shortfall (LTV Restore)</span>
              <p className={`font-mono font-bold ${position.cashShortfall > 0 ? "text-destructive" : "text-emerald-600"}`}>
                ₹{formatINR(position.cashShortfall)}
              </p>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b bg-muted/50 text-[10px] uppercase text-muted-foreground">
                  <th className="p-2.5">Security</th>
                  <th className="p-2.5">ISIN</th>
                  <th className="p-2.5">Pledgor</th>
                  <th className="p-2.5 text-right">Shares</th>
                  <th className="p-2.5 text-right">CMP</th>
                  <th className="p-2.5 text-right">Market Value</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {position.pledgedHoldings.map((h) => (
                  <tr key={h.id}>
                    <td className="p-2.5 font-medium">{h.securityName}</td>
                    <td className="p-2.5 font-mono">{h.isin || "—"}</td>
                    <td className="p-2.5">{h.pledgorName}</td>
                    <td className="p-2.5 text-right font-mono">{formatINR(h.sharesPledged)}</td>
                    <td className="p-2.5 text-right font-mono">₹{formatINR(h.currentPrice, 2)}</td>
                    <td className="p-2.5 text-right font-mono font-semibold">
                      ₹{formatINR(h.sharesPledged * h.currentPrice)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {isTopUp && (
            <div className="rounded-lg border border-red-300 bg-red-50/70 p-3 text-red-900 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
              {position.shortfallAmount > 0 ? (
                <p>
                  There is a security shortfall of <strong>₹{formatINR(position.shortfallAmount)}</strong> (or a cash
                  repayment shortfall of <strong>₹{formatINR(position.cashShortfall)}</strong>) to restore the agreed{" "}
                  <strong>{position.requiredCover.toFixed(2)}x</strong> security cover. Please pledge additional
                  approved securities or remit the shortfall amount within the stipulated cure period.
                </p>
              ) : (
                <p>
                  Current pledged collateral meets the agreed <strong>{position.requiredCover.toFixed(2)}x</strong>{" "}
                  security cover requirement. No immediate top-up is due.
                </p>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={() => window.print()} className="gap-1.5 text-xs">
            <Printer className="size-3.5" />
            Print
          </Button>
          <Button type="button" size="sm" onClick={onClose} className="text-xs">
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}
