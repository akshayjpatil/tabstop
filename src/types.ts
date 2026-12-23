export type Severity = "critical" | "serious" | "moderate" | "minor";
export interface Issue {
  id: string; rule: string; severity: Severity; wcag: string;
  message: string; selector: string; html?: string; fix: string; source: "axe" | "tabstop";
  /** Set when a standard was chosen and this finding is on a criterion it does not reference. */
  outsideStandard?: boolean;
}
export interface TabStop {
  index: number; selector: string; tag: string; role: string | null;
  name: string; tabindex: number | null; focusVisible: boolean | null;
}
export interface AuditReport {
  tool: "tabstop"; version: string; target: string; mode: "browser" | "dom";
  timestamp: string; score: number;
  summary: Record<Severity, number> & { total: number };
  issues: Issue[]; tabOrder: TabStop[];
  structure: { headings: { level: number; text: string }[]; landmarks: string[] };
  /** Honest limits of this run: what was not measured, or why browser mode was not used. */
  notes: string[];
  /** Present when the caller chose a standard. Never a compliance verdict. */
  standard?: import("./standards.js").StandardSummary;
}
export interface AuditOptions {
  /** auto = browser when Chromium is available, else DOM. browser = fail if unavailable. */
  mode?: "auto" | "dom" | "browser";
  /** false = refuse loopback/private/link-local addresses, including via redirects (hosted server). Default true. */
  allowPrivateNetwork?: boolean;
}
