# Accessibility standards and mandates

Researched on 2026-12-23. The data lives in `src/standards.ts`; change it there first.

**This is not legal advice, and tabstop never says a page complies with any of these.**
It only shows which findings map to criteria a mandate references.

| id | Region | WCAG | Status | Applies to | Dates | Source |
|---|---|---|---|---|---|---|
| `wcag22-aa` | International | 2.2 AA | guidance | Anyone; the newest WCAG recommendation in the 2.x line. | none | [primary](https://www.w3.org/news/2025/web-content-accessibility-guidelines-wcag-2-2-approved-as-iso-iec-international-standard/) |
| `us-ada-title-ii` | United States | 2.1 AA | law | State and local governments. | 2027-04-26: Public entities with a population of 50,000 or more<br>2028-04-26: Smaller public entities and special district governments | [secondary](https://www.consumerfinancialserviceslawmonitor.com/2026/04/doj-extends-title-ii-ada-web-accessibility-rule-compliance-deadlines-for-state-and-local-governments/) |
| `us-hhs-504` | United States | 2.1 AA | law | Recipients of HHS federal financial assistance, including many health and human services providers. | 2027-05-11: Recipients with 15 or more employees<br>2028-05-10: Recipients with fewer than 15 employees | [primary](https://www.federalregister.gov/documents/2026/05/11/2026-09266/extension-of-compliance-dates-for-nondiscrimination-on-the-basis-of-disability-accessibility-of-web) |
| `us-section-508` | United States | 2.0 AA | law | Federal agencies' information and communication technology, including what vendors sell them. | 2018-01-18: Federal agencies | [primary](https://www.w3.org/WAI/policies/united-states/) |
| `eu-en-301-549` | European Union | 2.1 AA | law | Public sector websites and apps; in-scope consumer products and services such as e-commerce and banking. | 2025-06-28: Products and services in scope of the European Accessibility Act | [secondary](https://accessibilityteam.eu/guidance/en-301-549-v4-1-1-kiedy-obowiazuje) |
| `uk-public-sector` | United Kingdom | 2.2 AA | law | Public sector websites and mobile apps. | 2018-09-23: Public sector bodies (regulations in force; phased duties followed) | [primary](https://www.gov.uk/guidance/accessibility-requirements-for-public-sector-websites-and-apps) |
| `ca-ontario-aoda` | Canada (Ontario) | 2.0 AA | law | Public sector, and organizations with 50 or more employees in Ontario. | 2021-01-01: Covered organizations | [secondary](https://evdev.dev/aoda-website-compliance) |
| `ca-manitoba` | Canada (Manitoba) | 2.1 AA | law | Organizations with one or more employees. | 2025-05-01: Covered organizations | [secondary](https://wisemedia.io/2026/09/24/website-accessibility-law-canada-alberta/) |
| `ca-federal` | Canada (federal) | 2.1 AA | law | Federally regulated entities. | 2027-12-05: Federal public sector web pages<br>2028-12-05: Federally regulated private sector with 100 or more employees | [secondary](https://wisemedia.io/2026/09/24/website-accessibility-law-canada-alberta/) |
| `in-sebi` | India | 2.1 AA | law | SEBI-regulated entities. | 2027-01-31: Audit and remediation (date reported for a later SEBI circular; confirm it) | [secondary](https://halfaccessible.com/india-digital-accessibility-compliance/) |
| `il-si-5568` | Israel | 2.0 AA | law | Providers of a public service, including many businesses; turnover-based exemptions exist. | none | [secondary](https://schwebel-law.com/en/writing/website-accessibility-law-israel) |
| `au-dda` | Australia | 2.2 AA | guidance | Organizations providing goods, services or facilities. The Act binds them; the guidelines themselves do not. | none | [secondary](https://seemeplease.com/knowledge/blog/australia-digital-accessibility-laws) |
| `jp-jis-x-8341-3` | Japan | 2.0 AA | guidance | Voluntary for private businesses, which still have reasonable accommodation duties. | none | [secondary](https://carloslastres.jp/en/insights/jis-accessibility-revision/) |

## Confirm before relying on these

- **Most sources are secondary** (law firms, consultancies, vendors). Only rows marked
  "primary" were read from the official publisher. The ADA Title II dates come from a
  law-firm summary of the April 2026 interim final rule.
- **EU:** EN 301 549 V4.1.1 moves to WCAG 2.2. We found no confirmation that the
  Official Journal has cited it, so the entry stays on V3.2.1 (WCAG 2.1).
- **India:** the 31 January 2027 date comes from a vendor blog reporting a SEBI circular
  of 30 October 2026 that we did not read.
- **Canada (federal):** the regulation names CAN/ASC-EN 301 549, not a WCAG version.
- **Not covered yet:** US state laws (for example Colorado HB21-1110), other Canadian
  provinces, the US Air Carrier Access Act and CVAA, and sector rules such as India's RBI circular.
- **WCAG 3.0** is still a W3C draft and no mandate here references it.
