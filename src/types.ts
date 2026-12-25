export type Severity = "critical" | "serious" | "moderate" | "minor";
/** The React component that rendered an element. Browser mode only. */
export interface SourceComponent {
  name: string;
  /** The components around it, nearest first: who used it, who used that, and so on. */
  path?: string[];
  /** Development builds only: where the element was written, or where the app uses the library component that wrote it. */
  source?: { file: string; line: number; column?: number };
}
export interface Issue {
  id: string; rule: string; severity: Severity; wcag: string;
  message: string; selector: string; html?: string; fix: string; source: "axe" | "tabstop";
  /** Keyboard traps only: the controls focus cycles through. */
  cycle?: string[];
  /** Mouse-only controls, and those Enter and Space do not work: the control's text or label, which tells it apart when a new one takes its place. */
  name?: string;
  /** Mouse-only controls only: set when just a walk of the whole page can find this, so its absence from a shorter one means nothing. */
  fullWalkOnly?: boolean;
  /** Controls that Enter and Space do not work only: set when that was seen by pressing them, not concluded from missing handlers. */
  verified?: boolean;
  /** Set when a standard was chosen and this finding is on a criterion it does not reference. */
  outsideStandard?: boolean;
  component?: SourceComponent;
}
/** Findings of one rule that probably come from the same code, so that one fix may settle them all. */
export interface Cause {
  rule: string; severity: Severity; count: number;
  /** Set when the elements come from the same component. Otherwise they have the same kind of markup. */
  component?: SourceComponent;
  /** A few of the elements. */
  selectors: string[];
  /** Set when the findings were labelled with the page or story they are from. */
  origins?: string[];
}
export interface TabStop {
  index: number; selector: string; tag: string; role: string | null;
  name: string; tabindex: number | null; focusVisible: boolean | null;
  /** Browser mode: the link target or field name, which tells controls apart when their text changes. */
  hint?: string;
  /** Only when keys were pressed, and only custom controls: whether Enter or Space did what a click does. */
  keys?: "work" | "fail" | "unknown";
  /** Browser mode: what the browser hands to assistive technology besides role and name. Absent when it could not be read. */
  exposed?: Exposed;
  component?: SourceComponent;
}
/** Read from the browser. It is not what a screen reader says: that varies with the screen reader and its settings. */
export interface Exposed {
  /** Such as { expanded: false, haspopup: "menu" }. Empty when there are none. */
  states: Record<string, string | boolean>;
  description?: string;
  /** Only of select lists, sliders and the like. Never what someone typed. */
  value?: string;
  level?: number;
  position?: { index: number; of?: number };
}
/** How a browser keyboard walk ended: the whole page, held by a modal or a trap, or given up. */
export type WalkEnd = "complete" | "modal" | "trap" | "capped" | "stopped" | "lost";
export interface AuditReport {
  tool: "tabstop"; version: string; target: string; mode: "browser" | "dom";
  timestamp: string; score: number;
  summary: Record<Severity, number> & { total: number; /** How many different elements have a finding. */ elements: number; /** Length of `causes`. */ causes: number };
  /** Findings in `issues` counted by rule, worst first. Keyboard rules list at most 50; `notes` then gives the total. Many of one rule often share a cause, such as one component. */
  byRule: { rule: string; severity: Severity; count: number }[];
  /** The same findings grouped by their likely shared cause, worst first. A finding with a cause of its own is a group of one. */
  causes: Cause[];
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
  /** Browser mode only, when the caller asked for one: the state the page was checked in. */
  setup?: PageSetup;
  /** Present when the caller chose a standard. Never a compliance verdict. */
  standard?: import("./standards.js").StandardSummary;
}
/** How to load a page and what to do on it before it is checked. Browser mode only. */
export interface PageSetup {
  /** Name of one of Playwright's device descriptors, such as "iPhone 15": its size, pixel ratio, touch, mobile layout and user
   *  agent, always rendered by Chromium. `viewport` then changes only the size. */
  device?: string;
  /** Window size in CSS pixels. Default 1280 x 800, or that of the device. */
  viewport?: { width: number; height: number };
  /** Selector of an element that must be visible before going on, for content that loads late. */
  waitFor?: string;
  /** Selectors of elements to click, in order, e.g. to open a menu or dismiss a cookie banner. Each must match one element. */
  click?: string[];
  /** After the walk, activate custom controls with Enter, Space and a click, in copies of the page that can send nothing, to see
   *  which of them work. Meant for test and staging pages. */
  pressKeys?: boolean;
}
export interface AuditOptions extends PageSetup {
  /** auto = browser when Chromium is available, else DOM. browser = fail if unavailable. */
  mode?: "auto" | "dom" | "browser";
  /** false = refuse loopback/private/link-local addresses, including via redirects (hosted server). Default true. */
  allowPrivateNetwork?: boolean;
  /** Browser mode, for a URL: what it shows is one component, so leave out the rules about a whole page. */
  component?: boolean;
}
