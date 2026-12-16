"use client";

import { AuditedClaim } from "@/lib/audit-engine";

interface AuditTraceabilityPanelProps {
  claim: AuditedClaim;
}

export function AuditTraceabilityPanel({ claim }: AuditTraceabilityPanelProps) {
  const { apiRequest, rawApiResponseSummary, calculation } = claim;

  return (
    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/80 p-4 text-xs text-slate-700">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
        <span className="font-semibold uppercase tracking-wide text-slate-600">
          Source Traceability &amp; Verification Proof
        </span>
        <span className="rounded bg-white px-2 py-0.5 font-mono text-[11px] text-slate-600 ring-1 ring-slate-200">
          Source: {claim.sourceSystem} &middot; Claim ID: {claim.id}
        </span>
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        {/* 1. Exact API Request */}
        <div className="rounded-md border border-slate-200 bg-white p-3">
          <p className="mb-1.5 font-semibold text-slate-900">1. Exact API Request</p>
          <dl className="space-y-1 text-[11px]">
            <div>
              <dt className="inline font-medium text-slate-500">Method: </dt>
              <dd className="inline font-mono text-slate-800">{apiRequest.method}</dd>
            </div>
            <div>
              <dt className="font-medium text-slate-500">Endpoint:</dt>
              <dd className="break-all font-mono text-[11px] text-slate-800">
                {apiRequest.endpoint}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-slate-500">Date Range: </dt>
              <dd className="inline font-mono text-slate-800">
                {apiRequest.dateRange
                  ? `${apiRequest.dateRange.startDate} to ${apiRequest.dateRange.endDate}`
                  : "None"}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-slate-500">Metrics: </dt>
              <dd className="inline font-mono text-slate-800">
                {apiRequest.metrics.join(", ")}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-slate-500">Filters: </dt>
              <dd className="inline font-mono text-slate-800">
                {apiRequest.filters ? JSON.stringify(apiRequest.filters) : "None"}
              </dd>
            </div>
          </dl>
          {apiRequest.requestBody && (
            <pre className="mt-2 max-h-32 overflow-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-slate-100">
              {JSON.stringify(apiRequest.requestBody, null, 2)}
            </pre>
          )}
        </div>

        {/* 2. Raw API Response Summary */}
        <div className="rounded-md border border-slate-200 bg-white p-3">
          <p className="mb-1.5 font-semibold text-slate-900">
            2. Raw API Return Summary
          </p>
          <dl className="space-y-1 text-[11px]">
            <div>
              <dt className="inline font-medium text-slate-500">Queried: </dt>
              <dd className="inline font-mono text-slate-800">
                {rawApiResponseSummary.queried ? "Yes" : "No"}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-slate-500">HTTP Status: </dt>
              <dd className="inline font-mono text-slate-800">
                {rawApiResponseSummary.httpStatus ?? "N/A"}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-slate-500">Note:</dt>
              <dd className="text-slate-700">{rawApiResponseSummary.note}</dd>
            </div>
          </dl>
          {rawApiResponseSummary.returnedMetrics && (
            <pre className="mt-2 max-h-32 overflow-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-emerald-200">
              {JSON.stringify(rawApiResponseSummary.returnedMetrics, null, 2)}
            </pre>
          )}
        </div>

        {/* 3. Calculation & Tolerance Check */}
        <div className="rounded-md border border-slate-200 bg-white p-3">
          <p className="mb-1.5 font-semibold text-slate-900">
            3. Verification Calculation
          </p>
          <dl className="space-y-1 text-[11px]">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Claimed Value:</dt>
              <dd className="font-mono font-semibold text-slate-900">
                {calculation.claimedValue !== null
                  ? `${calculation.claimedValue}${claim.unit === "percent" ? "%" : ""}`
                  : "N/A"}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Actual Value:</dt>
              <dd className="font-mono font-semibold text-slate-900">
                {calculation.actualValue !== null
                  ? `${calculation.actualValue}${claim.unit === "percent" ? "%" : ""}`
                  : "N/A"}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Absolute Diff:</dt>
              <dd className="font-mono text-slate-800">
                {calculation.diffAbsolute !== null
                  ? `${calculation.diffAbsolute > 0 ? "+" : ""}${calculation.diffAbsolute}${
                      claim.unit === "percent" ? " pts" : ""
                    }`
                  : "N/A"}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Percent Diff:</dt>
              <dd className="font-mono text-slate-800">
                {calculation.diffPercent !== null
                  ? `${calculation.diffPercent}%`
                  : "N/A"}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Tolerance Rule:</dt>
              <dd className="font-mono text-slate-800">
                &plusmn;{calculation.tolerancePercent}% (
                {calculation.withinTolerance === null
                  ? "Not evaluated"
                  : calculation.withinTolerance
                  ? "PASS"
                  : "FAIL"}
                )
              </dd>
            </div>
          </dl>
          <div className="mt-2 rounded bg-slate-100 p-2 font-mono text-[10px] text-slate-700">
            {calculation.formulaText}
          </div>
        </div>
      </div>
    </div>
  );
}
