/** Accessibility standards and mandates, and which findings each one references.
 *
 *  This maps findings to the WCAG success criteria a mandate points at. It never
 *  says whether a page complies: automated checks cover only part of WCAG, and
 *  most mandates add duties no scanner can see (see `obligations`).
 *
 *  Dates and versions change. Each entry carries its source and the day it was
 *  last checked; docs/standards.md records how strong each source is. */
import type { AuditReport, Issue } from "./types.js";

export type WcagVersion = "2.0" | "2.1" | "2.2";

export interface Milestone {
  /** ISO date the duty applies from. */
  date: string;
  who: string;
}

export interface Standard {
  id: string;
  name: string;
  region: string;
  /** WCAG version the mandate references. All entries are Level AA (which includes A). */
  wcag: WcagVersion;
  /** law = binding on those it covers; guidance = recommended or voluntary. */
  status: "law" | "guidance";
  appliesTo: string;
  citation: string;
  milestones: Milestone[];
  /** Criteria of that WCAG version the mandate leaves out. */
  excluded?: string[];
  /** Duties beyond the automated checks. Not exhaustive. */
  obligations: string[];
  source: string;
  /** primary = official publisher; secondary = law firm, consultancy or vendor page. */
  sourceType: "primary" | "secondary";
  lastChecked: string;
}

export const STANDARDS: readonly Standard[] = [
  {
    id: "wcag22-aa", name: "WCAG 2.2 Level AA (ISO/IEC 40500:2025)", region: "International", wcag: "2.2",
    status: "guidance", appliesTo: "Anyone; the newest WCAG recommendation in the 2.x line.",
    citation: "W3C WCAG 2.2; ISO/IEC 40500:2025", milestones: [], obligations: [],
    source: "https://www.w3.org/news/2025/web-content-accessibility-guidelines-wcag-2-2-approved-as-iso-iec-international-standard/",
    sourceType: "primary", lastChecked: "2026-12-23",
  },
  {
    id: "us-ada-title-ii", name: "ADA Title II web and mobile app rule", region: "United States", wcag: "2.1",
    status: "law", appliesTo: "State and local governments.",
    citation: "28 CFR part 35, subpart H, as amended by the April 2026 interim final rule",
    milestones: [
      { date: "2027-04-26", who: "Public entities with a population of 50,000 or more" },
      { date: "2028-04-26", who: "Smaller public entities and special district governments" },
    ],
    obligations: ["Covers mobile apps and documents as well as web pages.", "The rule has specific exceptions (for example some archived content); review them for your content."],
    source: "https://www.consumerfinancialserviceslawmonitor.com/2026/04/doj-extends-title-ii-ada-web-accessibility-rule-compliance-deadlines-for-state-and-local-governments/",
    sourceType: "secondary", lastChecked: "2026-12-23",
  },
  {
    id: "us-hhs-504", name: "HHS Section 504 web and mobile app rule", region: "United States", wcag: "2.1",
    status: "law", appliesTo: "Recipients of HHS federal financial assistance, including many health and human services providers.",
    citation: "45 CFR part 84, subpart I; compliance dates in 84.84(b), 91 FR 25496",
    milestones: [
      { date: "2027-05-11", who: "Recipients with 15 or more employees" },
      { date: "2028-05-10", who: "Recipients with fewer than 15 employees" },
    ],
    obligations: ["Covers mobile apps as well as web content."],
    source: "https://www.federalregister.gov/documents/2026/05/11/2026-09266/extension-of-compliance-dates-for-nondiscrimination-on-the-basis-of-disability-accessibility-of-web",
    sourceType: "primary", lastChecked: "2026-12-23",
  },
  {
    id: "us-section-508", name: "Revised Section 508 Standards", region: "United States", wcag: "2.0",
    status: "law", appliesTo: "Federal agencies' information and communication technology, including what vendors sell them.",
    citation: "Rehabilitation Act section 508; 36 CFR part 1194",
    milestones: [{ date: "2018-01-18", who: "Federal agencies" }],
    obligations: ["Also has hardware, software and support documentation requirements.", "Procurement usually asks vendors for an Accessibility Conformance Report (VPAT)."],
    source: "https://www.w3.org/WAI/policies/united-states/", sourceType: "primary", lastChecked: "2026-12-23",
  },
  {
    id: "eu-en-301-549", name: "European Accessibility Act and Web Accessibility Directive (EN 301 549 V3.2.1)", region: "European Union", wcag: "2.1",
    status: "law", appliesTo: "Public sector websites and apps; in-scope consumer products and services such as e-commerce and banking.",
    citation: "Directive (EU) 2019/882; Directive (EU) 2016/2102; EN 301 549",
    milestones: [{ date: "2025-06-28", who: "Products and services in scope of the European Accessibility Act" }],
    obligations: [
      "EN 301 549 has requirements beyond WCAG (for example documentation, support services and some hardware).",
      "EN 301 549 V4.1.1 (published September 2026) moves to WCAG 2.2. Check whether the EU Official Journal has cited it; until then V3.2.1 is the reference.",
      "Exemptions and national transposition differ by member state.",
    ],
    source: "https://accessibilityteam.eu/guidance/en-301-549-v4-1-1-kiedy-obowiazuje", sourceType: "secondary", lastChecked: "2026-12-23",
  },
  {
    id: "uk-public-sector", name: "UK Public Sector Bodies Accessibility Regulations", region: "United Kingdom", wcag: "2.2",
    status: "law", appliesTo: "Public sector websites and mobile apps.",
    citation: "Public Sector Bodies (Websites and Mobile Applications) (No. 2) Accessibility Regulations 2018",
    milestones: [{ date: "2018-09-23", who: "Public sector bodies (regulations in force; phased duties followed)" }],
    obligations: ["Publish and maintain an accessibility statement."],
    source: "https://www.gov.uk/guidance/accessibility-requirements-for-public-sector-websites-and-apps",
    sourceType: "primary", lastChecked: "2026-12-23",
  },
  {
    id: "ca-ontario-aoda", name: "Accessibility for Ontarians with Disabilities Act", region: "Canada (Ontario)", wcag: "2.0",
    status: "law", appliesTo: "Public sector, and organizations with 50 or more employees in Ontario.",
    citation: "O. Reg. 191/11, section 14", excluded: ["1.2.4", "1.2.5"],
    milestones: [{ date: "2021-01-01", who: "Covered organizations" }],
    obligations: ["File accessibility compliance reports when due."],
    source: "https://evdev.dev/aoda-website-compliance", sourceType: "secondary", lastChecked: "2026-12-23",
  },
  {
    id: "ca-manitoba", name: "Manitoba accessibility standard for information and communication", region: "Canada (Manitoba)", wcag: "2.1",
    status: "law", appliesTo: "Organizations with one or more employees.",
    citation: "M.R. 47/2022", milestones: [{ date: "2025-05-01", who: "Covered organizations" }], obligations: [],
    source: "https://wisemedia.io/2026/09/24/website-accessibility-law-canada-alberta/", sourceType: "secondary", lastChecked: "2026-12-23",
  },
  {
    id: "ca-federal", name: "Accessible Canada Act digital technology regulations", region: "Canada (federal)", wcag: "2.1",
    status: "law", appliesTo: "Federally regulated entities.",
    citation: "SOR/2025-255, which binds CAN/ASC-EN 301 549",
    milestones: [
      { date: "2027-12-05", who: "Federal public sector web pages" },
      { date: "2028-12-05", who: "Federally regulated private sector with 100 or more employees" },
    ],
    obligations: ["The binding text is CAN/ASC-EN 301 549, which has requirements beyond WCAG. The WCAG 2.1 mapping assumes its EN 301 549 V3.2.1 basis."],
    source: "https://wisemedia.io/2026/09/24/website-accessibility-law-canada-alberta/", sourceType: "secondary", lastChecked: "2026-12-23",
  },
  {
    id: "in-sebi", name: "SEBI digital accessibility circular (RPwD Act, IS 17802)", region: "India", wcag: "2.1",
    status: "law", appliesTo: "SEBI-regulated entities.",
    citation: "SEBI circular of 31 July 2025; RPwD Act 2016; RPwD Rules 2017, rule 15; IS 17802; GIGW",
    milestones: [{ date: "2027-01-31", who: "Audit and remediation (date reported for a later SEBI circular; confirm it)" }],
    obligations: ["Audit by an IAAP-certified accessibility professional.", "IS 17802 and GIGW have requirements beyond WCAG."],
    source: "https://halfaccessible.com/india-digital-accessibility-compliance/", sourceType: "secondary", lastChecked: "2026-12-23",
  },
  {
    id: "il-si-5568", name: "Israeli Standard SI 5568", region: "Israel", wcag: "2.0",
    status: "law", appliesTo: "Providers of a public service, including many businesses; turnover-based exemptions exist.",
    citation: "Service Accessibility Regulations (Adjustments) 5773-2013, regulation 35A",
    milestones: [], obligations: ["Publish an accessibility statement.", "SI 5568 includes national changes to WCAG 2.0."],
    source: "https://schwebel-law.com/en/writing/website-accessibility-law-israel", sourceType: "secondary", lastChecked: "2026-12-23",
  },
  {
    id: "au-dda", name: "Australian Human Rights Commission guidelines (Disability Discrimination Act)", region: "Australia", wcag: "2.2",
    status: "guidance", appliesTo: "Organizations providing goods, services or facilities. The Act binds them; the guidelines themselves do not.",
    citation: "Disability Discrimination Act 1992 section 24; AHRC guidelines, April 2025",
    milestones: [], obligations: ["The guidelines also point to relevant AAA criteria, which tabstop does not check."],
    source: "https://seemeplease.com/knowledge/blog/australia-digital-accessibility-laws", sourceType: "secondary", lastChecked: "2026-12-23",
  },
  {
    id: "jp-jis-x-8341-3", name: "JIS X 8341-3:2016", region: "Japan", wcag: "2.0",
    status: "guidance", appliesTo: "Voluntary for private businesses, which still have reasonable accommodation duties.",
    citation: "JIS X 8341-3:2016", milestones: [],
    obligations: ["A revision aligned with WCAG 2.2 is being drafted; check whether it has been published."],
    source: "https://carloslastres.jp/en/insights/jis-accessibility-revision/", sourceType: "secondary", lastChecked: "2026-12-23",
  },
];

/** Level A and AA success criteria introduced after WCAG 2.0. */
const ADDED_IN: Record<string, WcagVersion> = Object.fromEntries([
  ...["1.3.4", "1.3.5", "1.4.10", "1.4.11", "1.4.12", "1.4.13", "2.1.4", "2.5.1", "2.5.2", "2.5.3", "2.5.4", "4.1.3"].map(c => [c, "2.1"]),
  ...["2.4.11", "2.5.7", "2.5.8", "3.2.6", "3.3.7", "3.3.8"].map(c => [c, "2.2"]),
]);

export function getStandard(id: string): Standard {
  const s = STANDARDS.find(x => x.id === id.toLowerCase());
  if (!s) throw new Error(`Unknown standard "${id}". Choose one of: ${STANDARDS.map(x => x.id).join(", ")}`);
  return s;
}

export function criterionInScope(criterion: string, standard: Standard): boolean {
  if (standard.excluded?.includes(criterion)) return false;
  // 4.1.1 Parsing was removed in WCAG 2.2.
  if (criterion === "4.1.1") return standard.wcag !== "2.2";
  return (ADDED_IN[criterion] ?? "2.0") <= standard.wcag;
}

export interface StandardView {
  standard: Standard;
  /** Findings on criteria the standard references (and any with no criterion, to be safe). */
  relevant: Issue[];
  /** Findings outside it. Still real barriers; never hide them. */
  beyond: Issue[];
  milestones: (Milestone & { upcoming: boolean })[];
  note: string;
}

/** Where an entry comes from, saying so when that is not the official publisher. */
const describeSource = (s: Standard) => `Source checked ${s.lastChecked}` +
  (s.sourceType === "secondary" ? " (not the official publisher; confirm the dates and scope before relying on them)" : "") + `: ${s.source}`;

export function viewByStandard(issues: Issue[], id: string, today = new Date()): StandardView {
  const standard = getStandard(id);
  const relevant: Issue[] = [], beyond: Issue[] = [];
  for (const issue of issues) {
    const criteria = issue.wcag.match(/\b\d\.\d\.\d{1,2}\b/g) ?? [];
    (!criteria.length || criteria.some(c => criterionInScope(c, standard)) ? relevant : beyond).push(issue);
  }
  const day = today.toISOString().slice(0, 10);
  return {
    standard, relevant, beyond,
    milestones: standard.milestones.map(m => ({ ...m, upcoming: m.date > day })),
    note: `Findings mapped to criteria referenced by ${standard.name}. This is not a compliance determination or legal advice; ` +
      `automated checks cover only part of WCAG. ${describeSource(standard)}`,
  };
}

/** The mandate details attached to a report, plus how its findings divide. */
export type StandardSummary = Omit<StandardView, "standard" | "relevant" | "beyond" | "milestones"> &
  Omit<Standard, "milestones"> & { milestones: StandardView["milestones"]; relevantCount: number; beyondCount: number };

/** A copy of the report annotated for one standard. Score and findings are unchanged. */
export function withStandard(report: AuditReport, id: string, today = new Date()): AuditReport {
  const { standard, relevant, beyond, milestones, note } = viewByStandard(report.issues, id, today);
  const outside = new Set(beyond);
  return {
    ...report,
    issues: report.issues.map(i => outside.has(i) ? { ...i, outsideStandard: true } : i),
    standard: { ...standard, milestones, note, relevantCount: relevant.length, beyondCount: beyond.length },
  };
}

export function standardsToMarkdown(): string {
  return ["# Standards tabstop can map findings to", "",
    ...STANDARDS.map(s => `- \`${s.id}\`: ${s.name} (${s.region}, WCAG ${s.wcag} AA, ${s.status}). ${s.appliesTo}` +
      (s.milestones.length ? ` Dates: ${s.milestones.map(m => `${m.date} (${m.who})`).join("; ")}.` : "") + ` ${describeSource(s)}`),
    "", "Not legal advice. tabstop maps findings to criteria; it does not determine compliance."].join("\n");
}
