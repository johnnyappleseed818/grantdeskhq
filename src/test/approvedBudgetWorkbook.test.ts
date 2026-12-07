// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { applyDeterministicAccuracyChecks } from "../../server/accuracy";
import { normalizeCompilationSources } from "../../server/sourceNormalization";
import { prototypeFixture } from "../data/prototypeFixture";
import type { CompilationRequest } from "../types/prototype";

function file(role: "approvedBudget" | "ledgerExport", name: string, mimeType: string) {
  const bytes = fs.readFileSync(`public/samples/${name}`);
  return { role, name, mimeType, size: bytes.byteLength, data: `data:${mimeType};base64,${bytes.toString("base64")}` };
}

describe("approved-budget workbook normalization", () => {
  it("carries source-backed approved categories into deterministic report checks", async () => {
    const request: CompilationRequest = {
      organizationName: "Hope Community Services",
      grantName: "Youth Access Initiative",
      reportingPeriod: "January 1–June 30, 2026",
      files: [
        file("approvedBudget", "Approved_Grant_Budget.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        file("ledgerExport", "General_Ledger_Export.csv", "text/csv")
      ]
    };
    const normalized = await normalizeCompilationSources(request);
    expect(normalized.approvedBudgetLines).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceName: "Approved_Grant_Budget.xlsx", locator: "Approved Budget row 3", category: "Personnel", amount: 90_000 }),
      expect.objectContaining({ category: "Program Supplies", amount: 35_000 }),
      expect.objectContaining({ category: "Local Travel", amount: 15_000 }),
      expect.objectContaining({ category: "Indirect Overhead", amount: 10_000 })
    ]));
    expect(normalized.approvedBudgetLines).toHaveLength(4);

    const categoryFor = (transactionId: string) => transactionId.startsWith("PAY-") ? "Personnel"
      : transactionId.startsWith("SUP-") ? "Program Supplies"
        : transactionId.startsWith("TRV-") ? "Local Travel"
          : transactionId.startsWith("IND-") ? "Indirect Overhead"
            : "Unmapped";
    const result = applyDeterministicAccuracyChecks(
      normalized.request,
      {
        ...prototypeFixture,
        requirements: [],
        mappings: normalized.ledgerRows.map((row) => ({
          transactionId: row.id,
          date: row.date,
          description: row.description,
          amount: row.amount,
          suggestedCategory: categoryFor(row.id),
          confidence: 0.8,
          rationale: "Source-backed ledger category.",
          status: "review" as const
        }))
      },
      normalized.ledgerRows,
      normalized.approvedBudgetLines
    );
    expect(result.mappings.filter((mapping) => mapping.reportTreatment === "needs_category_review").map((mapping) => mapping.transactionId)).toEqual(["UNM-001"]);
    expect(result.financialAnalysis?.mappedActualTotal).toBe(74_150);
  });
});
