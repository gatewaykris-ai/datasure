"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { AuditedClaim, AuditReport, AuditStatus } from "@/lib/audit-engine";

interface AuditResultsViewProps {
  report: AuditReport;
  onNotify: (message: string, variant?: "success" | "info" | "warning" | "error") => void;
}

function formatMetricValue(value: number | null, unit: AuditedClaim["unit"]): string {
  if (value === null) return "—";
  if (unit === "percent") {
    return `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
  }
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function getStatusPillProps(status: AuditStatus): { label: string; className: string } {
  switch (status) {
    case "MATCH":
      return {
        label: "MATCH",
        className: "bg-[#16C60C] text-white",
      };
    case "MISMATCH":
      return {
        label: "MISMATCH",
        className: "bg-[#FF4D8D] text-white",
      };
    case "UNVERIFIED_FLAGGED":
      return {
        label: "UNVERIFIED",
        className: "bg-[#FF9F0A] text-white",
      };
  }
}

export function AuditResultsView({ report, onNotify }: AuditResultsViewProps) {
  const [narrativeTab, setNarrativeTab] = useState<"verified" | "flagged">("verified");
  const [statusFilter, setStatusFilter] = useState<"ALL" | AuditStatus>("ALL");
  const [copied, setCopied] = useState(false);

  const { summary, narrative } = report;
  const total = summary.totalClaims;
  const verifiableTotal = summary.matchedCount + summary.mismatchedCount;
  const accuracyPct =
    summary.verifiableAccuracyPercent !== null
      ? Math.round(summary.verifiableAccuracyPercent)
      : 0;

  const matchedPct = total > 0 ? Math.round((summary.matchedCount / total) * 100) : 0;
  const mismatchPct = total > 0 ? Math.round((summary.mismatchedCount / total) * 100) : 0;
  const flaggedPct = total > 0 ? Math.round((summary.unverifiedCount / total) * 100) : 0;

  const filteredClaims =
    statusFilter === "ALL"
      ? report.claims
      : report.claims.filter((c) => c.status === statusFilter);

  const handleCopyNarrative = async () => {
    try {
      await navigator.clipboard.writeText(narrative.fullMarkdown);
      setCopied(true);
      onNotify("Narrative copied to clipboard", "success");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onNotify("Unable to access clipboard in this browser context", "warning");
    }
  };

  return (
    <div className="space-y-6">
      {/* Executive KPI Summary (3-Card Bento Row) */}
      <section className="grid gap-6 lg:grid-cols-3">
        {/* Card 1: Deck Accuracy Score */}
        <div className="flex flex-col justify-between rounded-[30px] bg-white p-6 text-black sm:p-8">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-3">
              <p className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                Deck Accuracy Score
              </p>
              <p className="text-5xl font-extrabold tracking-tight text-black sm:text-6xl">
                {summary.verifiableAccuracyPercent !== null ? `${accuracyPct}%` : "N/A"}
              </p>
              <span className="inline-flex items-center rounded-full bg-[#16C60C]/15 px-3 py-1 text-xs font-bold text-[#16C60C]">
                {summary.matchedCount} of {verifiableTotal} verified
              </span>
            </div>

            <div
              className="flex h-36 w-10 shrink-0 items-end overflow-hidden rounded-2xl bg-[#F2F2F7] p-1"
              aria-label={`Deck accuracy ${accuracyPct}%`}
            >
              <div
                className="w-full rounded-xl bg-[#16C60C] transition-all duration-500"
                style={{ height: `${Math.max(accuracyPct, accuracyPct > 0 ? 8 : 0)}%` }}
              />
            </div>
          </div>
        </div>

        {/* Card 2: Claims Breakdown (%) */}
        <div className="flex flex-col justify-between rounded-[30px] bg-white p-6 text-black sm:p-8">
          <p className="text-xs font-bold uppercase tracking-wider text-neutral-400">
            Claims Breakdown (%)
          </p>

          <div className="mt-5 grid grid-cols-3 gap-4">
            {[
              { label: "Matched", pct: matchedPct, color: "#16C60C" },
              { label: "Mismatch", pct: mismatchPct, color: "#FF4D8D" },
              { label: "Flagged", pct: flaggedPct, color: "#FF9F0A" },
            ].map((bar) => (
              <div key={bar.label} className="flex flex-col items-center gap-2">
                <span className="text-sm font-extrabold tracking-tight text-black">
                  {bar.pct}%
                </span>
                <div className="flex h-24 w-10 items-end overflow-hidden rounded-2xl bg-[#F2F2F7] p-1">
                  <div
                    className="w-full rounded-xl transition-all duration-500"
                    style={{
                      height: `${Math.max(bar.pct, bar.pct > 0 ? 10 : 0)}%`,
                      backgroundColor: bar.color,
                    }}
                  />
                </div>
                <span className="text-[11px] font-semibold text-neutral-500">
                  {bar.label}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Card 3: Audit Scope & Grounding */}
        <div className="flex flex-col justify-between rounded-[30px] bg-white p-6 text-black sm:p-8">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-neutral-400">
              Audit Scope &amp; Grounding
            </p>
            <div className="mt-2 flex items-baseline gap-2.5">
              <span className="text-5xl font-extrabold tracking-tight text-black">
                {summary.totalClaims}
              </span>
              <span className="text-xs font-semibold text-neutral-500">
                claims &middot; {report.slideCount ?? "—"} slides scanned
              </span>
            </div>
          </div>

          <div className="mt-5 space-y-2.5">
            <div className="flex items-center justify-between rounded-2xl bg-[#F2F2F7] px-4 py-2.5">
              <span className="text-xs font-bold text-black">GA4 Data API</span>
              <span className="rounded-full bg-[#16C60C]/15 px-2.5 py-0.5 text-[11px] font-bold text-[#16C60C]">
                Connected
              </span>
            </div>
            <div className="flex items-center justify-between rounded-2xl bg-[#F2F2F7] px-4 py-2.5">
              <span className="text-xs font-bold text-black">
                Google Search Console
              </span>
              <span className="rounded-full bg-[#16C60C]/15 px-2.5 py-0.5 text-[11px] font-bold text-[#16C60C]">
                Connected
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Fact-Checked Narrative Card */}
      <section className="rounded-[30px] bg-white p-6 text-black sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="text-2xl font-extrabold tracking-tight text-black">
            Narrative
          </h2>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center rounded-full bg-[#F2F2F7] p-1">
              <button
                type="button"
                onClick={() => setNarrativeTab("verified")}
                className={`rounded-full px-4 py-1.5 text-xs font-bold transition ${
                  narrativeTab === "verified"
                    ? "bg-black text-white"
                    : "text-neutral-500 hover:text-black"
                }`}
              >
                Verified Facts
              </button>
              <button
                type="button"
                onClick={() => setNarrativeTab("flagged")}
                className={`rounded-full px-4 py-1.5 text-xs font-bold transition ${
                  narrativeTab === "flagged"
                    ? "bg-black text-white"
                    : "text-neutral-500 hover:text-black"
                }`}
              >
                Flagged Warnings
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleCopyNarrative()}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#F2F2F7] px-4 py-2 text-xs font-bold text-black transition hover:bg-neutral-200"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[#16C60C]" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy Narrative
                </>
              )}
            </button>
          </div>
        </div>

        <div className="mt-5 rounded-[22px] bg-[#F2F2F7] p-5 sm:p-6">
          {narrativeTab === "verified" ? (
            <div className="space-y-4">
              <p className="text-sm font-medium leading-relaxed text-neutral-800">
                {narrative.executiveSummary}
              </p>
              <ul className="space-y-2.5">
                {narrative.verifiedHighlights.map((item, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-3 text-sm leading-relaxed text-neutral-800"
                  >
                    <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-[#16C60C]" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="space-y-4">
              {narrative.mismatchAlerts.length === 0 &&
              narrative.unverifiedWarnings.length === 0 ? (
                <p className="text-sm font-medium text-neutral-500">
                  No mismatches or unverified claims flagged in this audit.
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {narrative.mismatchAlerts.map((item, idx) => (
                    <li
                      key={`mismatch-${idx}`}
                      className="flex items-start gap-3 text-sm leading-relaxed text-neutral-800"
                    >
                      <span className="mt-1.5 shrink-0 rounded-full bg-[#FF4D8D] px-2 py-0.5 text-[10px] font-bold text-white">
                        MISMATCH
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                  {narrative.unverifiedWarnings.map((item, idx) => (
                    <li
                      key={`unverified-${idx}`}
                      className="flex items-start gap-3 text-sm leading-relaxed text-neutral-800"
                    >
                      <span className="mt-1.5 shrink-0 rounded-full bg-[#FF9F0A] px-2 py-0.5 text-[10px] font-bold text-white">
                        FLAGGED
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Claim-by-Claim Audit Report Card */}
      <section className="rounded-[30px] bg-white p-6 text-black sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="text-2xl font-extrabold tracking-tight text-black">
            Reports
          </h2>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: "ALL", label: "All" },
                { key: "MATCH", label: "Match" },
                { key: "MISMATCH", label: "Mismatch" },
                { key: "UNVERIFIED_FLAGGED", label: "Unverified" },
              ] as const
            ).map((pill) => (
              <button
                key={pill.key}
                type="button"
                onClick={() => setStatusFilter(pill.key)}
                className={`rounded-full px-4 py-1.5 text-xs font-bold transition ${
                  statusFilter === pill.key
                    ? "bg-black text-white"
                    : "bg-[#F2F2F7] text-neutral-500 hover:text-black"
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-6 divide-y divide-neutral-100">
          {filteredClaims.length === 0 ? (
            <p className="py-8 text-center text-sm font-medium text-neutral-400">
              No claims match this filter.
            </p>
          ) : (
            filteredClaims.map((claim) => {
              const pill = getStatusPillProps(claim.status);
              return (
                <div
                  key={claim.id}
                  className="flex flex-col justify-between gap-4 py-4 first:pt-0 last:pb-0 lg:flex-row lg:items-center"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center rounded-full bg-[#F2F2F7] px-2.5 py-0.5 font-mono text-[11px] font-bold text-black">
                        S{claim.slideNumber}
                      </span>
                      <span className="text-sm font-bold text-black">
                        {claim.metricLabel}
                      </span>
                      <span className="rounded-full bg-[#F2F2F7] px-2 py-0.5 font-mono text-[10px] font-bold text-neutral-500">
                        {claim.sourceSystem}
                      </span>
                    </div>
                    <p className="truncate text-xs text-neutral-500">
                      <span className="font-mono text-neutral-400">
                        {claim.startDate && claim.endDate
                          ? `${claim.startDate} → ${claim.endDate}`
                          : claim.dateRangeText}
                      </span>
                      <span className="mx-2 text-neutral-300">&bull;</span>
                      <span>{claim.claimText}</span>
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-6">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">
                        Claimed
                      </p>
                      <p className="font-mono text-sm font-bold text-black">
                        {formatMetricValue(claim.claimedValue, claim.unit)}
                      </p>
                    </div>

                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">
                        Actual API
                      </p>
                      <p className="font-mono text-sm font-bold text-black">
                        {formatMetricValue(claim.actualValue, claim.unit)}
                      </p>
                    </div>

                    <div className="min-w-[68px]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">
                        Variance %
                      </p>
                      <p className="font-mono text-sm font-bold text-black">
                        {claim.calculation.diffPercent !== null
                          ? `${claim.calculation.diffPercent}%`
                          : "—"}
                      </p>
                    </div>

                    <span
                      className={`inline-flex min-w-[96px] items-center justify-center rounded-full px-3 py-1 text-[11px] font-extrabold tracking-wide ${pill.className}`}
                    >
                      {pill.label}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
