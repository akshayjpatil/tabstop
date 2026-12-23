export type Severity = "critical" | "serious" | "moderate" | "minor";
export interface Issue {
  id: string; rule: string; severity: Severity; wcag: string;
  message: string; selector: string; html?: string; fix: string; source: "axe" | "tabstop";
  /** Keyboard traps only: the controls focus cycles through. */
  cycle?: string[];
  /** Mouse-only controls only: the control's text or label, which tells it apart when a new one takes its place. */
  name?: string;
  /** Mouse-only controls only: set when just a walk of the whole page can find this, so its absence from a shorter one means nothing. */
  fullWalkOnly?: boolean;
  /** Set when a standard was chosen and this finding is on a criterion it does not reference. */
  outsideStandard?: boolean;
}
export interface TabStop {
  index: number; selector: string; tag: string; role: string | null;
  name: string; tabindex: number | null; focusVisible: boolean | null;
  /** Browser mode: the link target or field name, which tells controls apart when their text changes. */
  hint?: string;
}
/** How a browser keyboard walk ended: the whole page, held by a modal or a trap, or given up. */
export type WalkEnd = "complete" | "modal" | "trap" | "capped" | "stopped" | "lost";
export interface AuditReport {
  tool: "tabstop"; version: string; target: string; mode: "browser" | "dom";
  timestamp: string; score: number;
  summary: Record<Severity, number> & { total: number };
  issues: Issue[]; tabOrder: TabStop[];
  structure: { headings: { level: number; text: string }[]; landmarks: string[] };
  /** Honest limits of this run: what was not measured, or why browser mode was not used. */
  notes: string[];
  /** Browser mode only. */
  walkEnd?: WalkEnd;
  /** Browser mode only: the walk began part-way through the page (autofocus or #fragment) and wrapped. */
  startsMidPage?: boolean;
  /** Browser mode only: false when the search for mouse-only controls failed or covered only part of the page. */
  mouseOnlyChecked?: boolean;
  /** Present when the caller chose a standard. Never a compliance verdict. */
  standard?: import("./standards.js").StandardSummary;
}
export interface AuditOptions {
  /** auto = browser when Chromium is available, else DOM. browser = fail if unavailable. */
  mode?: "auto" | "dom" | "browser";
  /** false = refuse loopback/private/link-local addresses, including via redirects (hosted server). Default true. */
  allowPrivateNetwork?: boolean;
}
