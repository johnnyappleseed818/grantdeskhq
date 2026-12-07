import readExcelFile, { readSheet } from "read-excel-file/node";
import { detectRoleFromHeaders } from "../src/lib/fileRoleDetection.ts";
import type { CompilationRequest, CompilerFile } from "../src/types/prototype.ts";
import type { FinancialLedgerRow } from "./financialControls.ts";

type Cell = string | number | boolean | Date | null;

export interface NormalizedCompilationSources {
  request: CompilationRequest;
  ledgerRows: FinancialLedgerRow[];
  approvedBudgetLines: ApprovedBudgetLine[];
  correctedLedgerRole: boolean;
}

/** Source-backed lines from an approved budget workbook. These remain tied to
 * the uploaded file and are used only by deterministic financial controls. */
export interface ApprovedBudgetLine {
  sourceName: string;
  locator: string;
  category: string;
  amount: number;
}

export async function normalizeCompilationSources(request: CompilationRequest): Promise<NormalizedCompilationSources> {
  let correctedLedgerRole = false;
  let files = request.files.map((file) => ({ ...file }));
  if (!files.some((file) => file.role === "ledgerExport")) {
    for (const file of files.filter((item) => item.role === "approvedBudget" && isTabular(item))) {
      const rows = await tabularRows(file);
      if (detectTabularRole(rows) !== "ledgerExport") continue;
      files = files.map((item) => item === file || (item.name === file.name && item.role === file.role) ? { ...item, role: "ledgerExport" as const } : item);
      correctedLedgerRole = true;
      break;
    }
  }
  const normalizedRequest = { ...request, files };
  const ledgerFile = files.find((file) => file.role === "ledgerExport" && isTabular(file));
  return {
    request: normalizedRequest,
    ledgerRows: ledgerFile ? ledgerRows(await tabularRows(ledgerFile)) : [],
    approvedBudgetLines: await approvedBudgetLines(files),
    correctedLedgerRole
  };
}

async function approvedBudgetLines(files: CompilerFile[]): Promise<ApprovedBudgetLine[]> {
  const lines: ApprovedBudgetLine[] = [];
  for (const file of files.filter((item) => item.role === "approvedBudget" && isTabular(item))) {
    const sheets = await workbookSheets(file);
    for (const { name, rows } of sheets) {
      const headerIndex = rows.findIndex((row) => {
        const values = row.map(cellText).map((value) => value.trim().toLowerCase());
        return values.some((value) => /^(?:budget )?category$/.test(value))
          && values.some((value) => /^approved (?:annual )?(?:budget|amount)$/.test(value));
      });
      if (headerIndex < 0) continue;
      const header = rows[headerIndex].map(cellText).map((value) => value.trim().toLowerCase());
      const categoryColumn = header.findIndex((value) => /^(?:budget )?category$/.test(value));
      const amountColumn = header.findIndex((value) => /^approved (?:annual )?(?:budget|amount)$/.test(value));
      if (categoryColumn < 0 || amountColumn < 0) continue;
      for (let index = headerIndex + 1; index < rows.length; index += 1) {
        const category = cellText(rows[index][categoryColumn]).trim();
        const amount = amountValue(rows[index][amountColumn]);
        if (!category || !Number.isFinite(amount) || /^total$/i.test(category)) continue;
        lines.push({ sourceName: file.name, locator: `${name || "Workbook"} row ${index + 1}`, category, amount });
      }
    }
  }
  return [...new Map(lines.map((line) => [`${line.sourceName}\u0000${line.category.toLowerCase()}`, line])).values()];
}

function isTabular(file: CompilerFile) {
  const name = file.name.toLowerCase();
  return name.endsWith(".csv") || name.endsWith(".xlsx") || file.mimeType.includes("csv") || file.mimeType.includes("spreadsheetml");
}

async function tabularRows(file: CompilerFile): Promise<Cell[][]> {
  const encoded = file.data.split(",", 2)[1];
  if (!encoded) return [];
  const buffer = Buffer.from(encoded, "base64");
  if (file.name.toLowerCase().endsWith(".xlsx") || file.mimeType.includes("spreadsheetml")) {
    try { return await readSheet(buffer, 1) as Cell[][]; }
    catch { return []; }
  }
  return buffer.toString("utf8").split(/\r?\n/).filter((line) => line.trim() && !line.startsWith("#")).map(csvRow);
}

async function workbookSheets(file: CompilerFile): Promise<Array<{ name: string; rows: Cell[][] }>> {
  const encoded = file.data.split(",", 2)[1];
  if (!encoded) return [];
  const buffer = Buffer.from(encoded, "base64");
  if (file.name.toLowerCase().endsWith(".xlsx") || file.mimeType.includes("spreadsheetml")) {
    try {
      const sheets = await readExcelFile(buffer) as Array<{ name?: unknown; rows?: unknown; data?: unknown; sheet?: unknown }>;
      return sheets.map((sheet) => ({
        name: typeof (sheet.name ?? sheet.sheet) === "string" ? String(sheet.name ?? sheet.sheet) : "Workbook",
        rows: (Array.isArray(sheet.rows) ? sheet.rows : Array.isArray(sheet.data) ? sheet.data : []) as Cell[][]
      }));
    } catch {
      return [];
    }
  }
  return [{ name: "Delimited text", rows: await tabularRows(file) }];
}

function detectTabularRole(rows: Cell[][]) {
  for (const row of rows.slice(0, 12)) {
    const detected = detectRoleFromHeaders(row.map(cellText));
    if (detected) return detected;
  }
  return detectRoleFromHeaders(rows.slice(0, 5).flat().map(cellText));
}

function ledgerRows(rows: Cell[][]): FinancialLedgerRow[] {
  const headerIndex = rows.slice(0, 12).findIndex((row) => detectRoleFromHeaders(row.map(cellText)) === "ledgerExport");
  if (headerIndex < 0) return [];
  const header = rows[headerIndex].map((value) => cellText(value).toLowerCase());
  const column = (...names: string[]) => header.findIndex((value) => names.includes(value));
  const idColumn = column("transaction id", "transaction id #", "transaction number", "id");
  const dateColumn = column("date", "transaction date");
  const descriptionColumn = column("vendor or memo", "description", "memo", "vendor/payee", "vendor / payee");
  const amountColumn = column("amount", "transaction amount");
  const accountColumn = column("gl account", "account", "account name", "general ledger account");
  const vendorColumn = column("vendor/payee", "vendor / payee", "vendor", "payee", "vendor or memo");
  return rows.slice(headerIndex + 1).map((row) => {
    // Real accounting exports occasionally contain a malformed row whose cells
    // shift left or right after the stable ID/date columns. Recover the amount
    // only when it is in an immediately adjacent column, then apply that same
    // offset to the descriptive fields. This preserves the row without guessing
    // its financial value or silently dropping it.
    const resolvedAmountColumn = nearbyAmountColumn(row, amountColumn);
    const detailOffset = resolvedAmountColumn === amountColumn ? 0 : resolvedAmountColumn - amountColumn;
    const detailCell = (index: number) => row[index < 0 ? index : index + detailOffset];
    return {
      id: cellText(row[idColumn]).trim(),
      date: dateText(row[dateColumn]),
      description: cellText(detailCell(descriptionColumn)).trim(),
      amount: amountValue(row[resolvedAmountColumn]),
      account: cellText(detailCell(accountColumn)).trim(),
      vendor: cellText(detailCell(vendorColumn)).trim()
    };
  }).filter((row) => row.id && Number.isFinite(row.amount));
}

function nearbyAmountColumn(row: Cell[], expectedColumn: number) {
  if (expectedColumn < 0 || Number.isFinite(amountValue(row[expectedColumn]))) return expectedColumn;
  for (let distance = 1; distance <= 2; distance += 1) {
    for (const candidate of [expectedColumn - distance, expectedColumn + distance]) {
      if (candidate >= 0 && Number.isFinite(amountValue(row[candidate]))) return candidate;
    }
  }
  return expectedColumn;
}

function cellText(value: Cell | undefined) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value === null || value === undefined ? "" : String(value);
}

function dateText(value: Cell | undefined) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return cellText(value).trim();
}

function amountValue(value: Cell | undefined) {
  if (typeof value === "number") return value;
  const normalized = cellText(value).trim().replaceAll(",", "").replace(/^\((.+)\)$/, "-$1").replace(/[$\s]/g, "");
  return normalized ? Number(normalized) : Number.NaN;
}

function csvRow(line: string): string[] {
  const values: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"' && quoted && line[index + 1] === '"') { value += '"'; index += 1; }
    else if (character === '"') quoted = !quoted;
    else if (character === "," && !quoted) { values.push(value); value = ""; }
    else value += character;
  }
  values.push(value);
  return values;
}
