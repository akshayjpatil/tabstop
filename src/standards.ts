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
  /** WCAG version the mandate references, always at Level AA (which includes A). null = it names none, so no finding is left out. */
  wcag: WcagVersion | null;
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
    citation: "28 CFR part 35, subpart H; compliance dates in 35.200(b), 91 FR 20902 (April 2026 interim final rule)",
    milestones: [
      { date: "2027-04-26", who: "Public entities with a population of 50,000 or more" },
      { date: "2028-04-26", who: "Smaller public entities and special district governments" },
    ],
    obligations: ["Covers mobile apps and documents as well as web pages.", "The rule has specific exceptions (for example some archived content); review them for your content."],
    source: "https://www.govinfo.gov/content/pkg/FR-2026-04-20/html/2026-07663.htm",
    sourceType: "primary", lastChecked: "2026-12-25",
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
    citation: "Rehabilitation Act section 508; 36 CFR part 1194, Appendix A",
    milestones: [{ date: "2018-01-18", who: "Federal agencies" }],
    obligations: ["Also has hardware, software and support documentation requirements.", "Procurement usually asks vendors for an Accessibility Conformance Report (VPAT)."],
    source: "https://www.access-board.gov/ict/", sourceType: "primary", lastChecked: "2026-12-25",
  },
  {
    id: "eu-en-301-549", name: "Web Accessibility Directive (EN 301 549 V3.2.1)", region: "European Union", wcag: "2.1",
    status: "law", appliesTo: "Public sector websites and mobile apps. For private companies' products and services, see eu-eaa.",
    citation: "Directive (EU) 2016/2102; Implementing Decision (EU) 2018/2048 as amended by (EU) 2021/1339, which cites EN 301 549 V3.2.1",
    milestones: [
      { date: "2019-09-23", who: "Websites published since 23 September 2018" },
      { date: "2020-09-23", who: "All other websites" },
      { date: "2021-06-23", who: "Mobile apps" },
    ],
    obligations: [
      "Publish an accessibility statement.",
      "EN 301 549 has requirements beyond WCAG (for example documentation, support services and some hardware).",
      "EN 301 549 V4.1.1 (published September 2026) moves to WCAG 2.2. We found no sign that the EU Official Journal has cited it yet; check again.",
      "Exemptions and national transposition differ by member state.",
    ],
    source: "https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32021D1339", sourceType: "primary", lastChecked: "2026-12-25",
  },
  {
    id: "eu-eaa", name: "European Accessibility Act", region: "European Union", wcag: null,
    status: "law", appliesTo: "In-scope consumer products and services such as e-commerce, banking, electronic communications, transport and e-books.",
    citation: "Directive (EU) 2019/882, Annex I",
    milestones: [{ date: "2025-06-28", who: "Products and services in scope" }],
    obligations: [
      "The Act sets its own requirements in Annex I. It names neither WCAG nor EN 301 549, and we found no harmonised standard cited for it in the EU Official Journal. Ask which standard your national authority expects.",
      "Annex I also covers information about the service, support services and products, which no web page check can see.",
      "Microenterprises providing services are exempt, and there are transition periods up to 2030. Other exemptions and national transposition differ by member state.",
    ],
    source: "https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32019L0882", sourceType: "primary", lastChecked: "2026-12-25",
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
    milestones: [
      { date: "2020-01-01", who: "Government of Ontario and Legislative Assembly, including intranets" },
      { date: "2021-01-01", who: "Other covered organizations" },
    ],
    obligations: ["For the Government of Ontario and the Legislative Assembly, 1.2.4 and 1.2.5 apply too.", "File accessibility compliance reports when due; businesses and non-profits with 20 or more employees must too."],
    source: "https://www.ontario.ca/laws/regulation/110191", sourceType: "primary", lastChecked: "2026-12-25",
  },
  {
    id: "ca-manitoba", name: "Manitoba accessibility standard for information and communication", region: "Canada (Manitoba)", wcag: "2.1",
    status: "law", appliesTo: "Organizations with one or more employees in Manitoba.",
    citation: "M.R. 47/2022", 
    milestones: [
      { date: "2023-05-01", who: "Government departments" },
      { date: "2024-05-01", who: "Government agencies, health authorities, larger cities, educational institutions and libraries" },
      { date: "2025-05-01", who: "All other covered organizations" },
    ],
    obligations: ["The regulation has exceptions, for example for undue hardship and content you do not control."],
    source: "https://web2.gov.mb.ca/laws/regs/current/047-2022.php?lang=en", sourceType: "primary", lastChecked: "2026-12-25",
  },
  {
    id: "ca-federal", name: "Accessible Canada Act digital technology regulations", region: "Canada (federal)", wcag: "2.1",
    status: "law", appliesTo: "Federally regulated entities.",
    citation: "SOR/2025-255, which binds CAN/ASC-EN 301 549",
    milestones: [
      { date: "2027-12-05", who: "Federal public sector web pages" },
      { date: "2028-12-05", who: "Federally regulated private sector with 100 or more employees" },
    ],
    obligations: ["The binding text is CAN/ASC-EN 301 549, which has requirements beyond WCAG. The WCAG 2.1 mapping assumes its EN 301 549 V3.2.1 basis.",
      "Covers pages created or updated after the duty applies. Transport, broadcasting and telecom providers have carve-outs."],
    source: "https://gazette.gc.ca/rp-pr/p2/2025/2025-12-17/html/sor-dors255-eng.html", sourceType: "primary", lastChecked: "2026-12-25",
  },
  {
    id: "in-sebi", name: "SEBI digital accessibility circular (RPwD Act, IS 17802)", region: "India", wcag: "2.1",
    status: "law", appliesTo: "SEBI-regulated entities.",
    citation: "SEBI circulars of 31 July 2025 and 30 October 2026; RPwD Act 2016; RPwD Rules 2017, rule 15; IS 17802; GIGW",
    milestones: [{ date: "2027-01-31", who: "Appoint an IAAP-certified auditor, audit and remediate" }],
    obligations: ["The circular names WCAG 2.1 \"or latest version\", so check WCAG 2.2 too.", "Annual audit by an IAAP-certified accessibility professional.", "IS 17802 and GIGW have requirements beyond WCAG."],
    source: "https://www.sebi.gov.in/sebi_data/attachdocs/oct-2026/1793363799724.pdf", sourceType: "primary", lastChecked: "2026-12-25",
  },
  {
    id: "il-si-5568", name: "Israeli Standard SI 5568", region: "Israel", wcag: "2.0",
    status: "law", appliesTo: "Providers of a public service, including many businesses; turnover-based exemptions exist.",
    citation: "Service Accessibility Regulations (Adjustments) 5773-2013, regulation 35A; SI 5568 part 1 (2023)", excluded: ["1.2.4", "1.2.5", "3.1.2"],
    milestones: [], obligations: ["Publish an accessibility statement.", "SI 5568 changes some WCAG 2.0 levels: 2.4.10 Section Headings becomes AA, while 1.2.4, 1.2.5 and 3.1.2 are not required at AA."],
    source: "https://www.gov.il/BlobFolder/legalinfo/israeli_accessibility_standards_pdf/he/sitedocs_si-5568-1-september-2023.pdf", sourceType: "primary", lastChecked: "2026-12-25",
  },
  {
    id: "au-dda", name: "Australian Human Rights Commission guidelines (Disability Discrimination Act)", region: "Australia", wcag: "2.2",
    status: "guidance", appliesTo: "Organizations providing goods, services or facilities. The Act binds them; the guidelines themselves do not.",
    citation: "Disability Discrimination Act 1992 section 24; AHRC guidelines, April 2025",
    milestones: [], obligations: ["The guidelines also point to relevant AAA criteria, which tabstop does not check."],
    source: "https://humanrights.gov.au/resource-hub/by-resource-type/guidelines-and-standards/guides-and-standards-disability-rights/chapter-3-standards-and-guidelines-digital-accessibility", sourceType: "primary", lastChecked: "2026-12-25",
  },
  {
    id: "jp-jis-x-8341-3", name: "JIS X 8341-3:2016", region: "Japan", wcag: "2.0",
    status: "guidance", appliesTo: "Voluntary for private businesses, which still have reasonable accommodation duties.",
    citation: "JIS X 8341-3:2016", milestones: [],
    obligations: ["A revision expected to match WCAG 2.2 is planned for 2027-2028; check whether it has been published."],
    source: "https://waic.jp/wp-content/uploads/2026/09/what-is-jis-x-8341-3.pdf", sourceType: "secondary", lastChecked: "2026-12-25",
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
  if (standard.wcag === null) return true;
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

export const describeWcag = (s: Pick<Standard, "wcag">) => (s.wcag ? `WCAG ${s.wcag} Level AA` : "names no WCAG version");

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
    note: (standard.wcag ? `Findings mapped to criteria referenced by ${standard.name}. ` : `${standard.name} names no WCAG version, so no finding is mapped to it or left out. `) + `This is not a compliance determination or legal advice; ` +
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
    ...STANDARDS.map(s => `- \`${s.id}\`: ${s.name} (${s.region}, ${describeWcag(s)}, ${s.status}). ${s.appliesTo}` +
      (s.milestones.length ? ` Dates: ${s.milestones.map(m => `${m.date} (${m.who})`).join("; ")}.` : "") + ` ${describeSource(s)}`),
    "", "Not legal advice. tabstop maps findings to criteria; it does not determine compliance."].join("\n");
}
