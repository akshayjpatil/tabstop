# Accessibility standards and mandates

Researched on 2026-12-23, and checked against official publications on 2026-12-25. The data lives in `src/standards.ts`; change it there first.

**This is not legal advice, and tabstop never says a page complies with any of these.**
It only shows which findings map to criteria a mandate references.

| id | Region | WCAG | Status | Applies to | Dates | Source, checked |
|---|---|---|---|---|---|---|
| `wcag22-aa` | International | 2.2 AA | guidance | Anyone; the newest WCAG recommendation in the 2.x line. | none | [primary](https://www.w3.org/news/2025/web-content-accessibility-guidelines-wcag-2-2-approved-as-iso-iec-international-standard/), 2026-12-23 |
| `us-ada-title-ii` | United States | 2.1 AA | law | State and local governments. | 2027-04-26: Public entities with a population of 50,000 or more<br>2028-04-26: Smaller public entities and special district governments | [primary](https://www.govinfo.gov/content/pkg/FR-2026-04-20/html/2026-07663.htm), 2026-12-25 |
| `us-hhs-504` | United States | 2.1 AA | law | Recipients of HHS federal financial assistance, including many health and human services providers. | 2027-05-11: Recipients with 15 or more employees<br>2028-05-10: Recipients with fewer than 15 employees | [primary](https://www.federalregister.gov/documents/2026/05/11/2026-09266/extension-of-compliance-dates-for-nondiscrimination-on-the-basis-of-disability-accessibility-of-web), 2026-12-23 |
| `us-section-508` | United States | 2.0 AA | law | Federal agencies' information and communication technology, including what vendors sell them. | 2018-01-18: Federal agencies | [primary](https://www.access-board.gov/ict/), 2026-12-25 |
| `eu-en-301-549` | European Union | 2.1 AA | law | Public sector websites and mobile apps. For private companies' products and services, see eu-eaa. | 2019-09-23: Websites published since 23 September 2018<br>2020-09-23: All other websites<br>2021-06-23: Mobile apps | [primary](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32021D1339), 2026-12-25 |
| `eu-eaa` | European Union | none named | law | In-scope consumer products and services such as e-commerce, banking, electronic communications, transport and e-books. | 2025-06-28: Products and services in scope | [primary](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32019L0882), 2026-12-25 |
| `uk-public-sector` | United Kingdom | 2.2 AA | law | Public sector websites and mobile apps. | 2018-09-23: Public sector bodies (regulations in force; phased duties followed) | [primary](https://www.gov.uk/guidance/accessibility-requirements-for-public-sector-websites-and-apps), 2026-12-23 |
| `ca-ontario-aoda` | Canada (Ontario) | 2.0 AA, without 1.2.4, 1.2.5 | law | Public sector, and organizations with 50 or more employees in Ontario. | 2020-01-01: Government of Ontario and Legislative Assembly, including intranets<br>2021-01-01: Other covered organizations | [primary](https://www.ontario.ca/laws/regulation/110191), 2026-12-25 |
| `ca-manitoba` | Canada (Manitoba) | 2.1 AA | law | Organizations with one or more employees in Manitoba. | 2023-05-01: Government departments<br>2024-05-01: Government agencies, health authorities, larger cities, educational institutions and libraries<br>2025-05-01: All other covered organizations | [primary](https://web2.gov.mb.ca/laws/regs/current/047-2022.php?lang=en), 2026-12-25 |
| `ca-federal` | Canada (federal) | 2.1 AA | law | Federally regulated entities. | 2027-12-05: Federal public sector web pages<br>2028-12-05: Federally regulated private sector with 100 or more employees | [primary](https://gazette.gc.ca/rp-pr/p2/2025/2025-12-17/html/sor-dors255-eng.html), 2026-12-25 |
| `in-sebi` | India | 2.1 AA | law | SEBI-regulated entities. | 2027-01-31: Appoint an IAAP-certified auditor, audit and remediate | [primary](https://www.sebi.gov.in/sebi_data/attachdocs/oct-2026/1793363799724.pdf), 2026-12-25 |
| `il-si-5568` | Israel | 2.0 AA, without 1.2.4, 1.2.5, 3.1.2 | law | Providers of a public service, including many businesses; turnover-based exemptions exist. | none | [primary](https://www.gov.il/BlobFolder/legalinfo/israeli_accessibility_standards_pdf/he/sitedocs_si-5568-1-september-2023.pdf), 2026-12-25 |
| `au-dda` | Australia | 2.2 AA | guidance | Organizations providing goods, services or facilities. The Act binds them; the guidelines themselves do not. | none | [primary](https://humanrights.gov.au/resource-hub/by-resource-type/guidelines-and-standards/guides-and-standards-disability-rights/chapter-3-standards-and-guidelines-digital-accessibility), 2026-12-25 |
| `jp-jis-x-8341-3` | Japan | 2.0 AA | guidance | Voluntary for private businesses, which still have reasonable accommodation duties. | none | [secondary](https://waic.jp/wp-content/uploads/2026/09/what-is-jis-x-8341-3.pdf), 2026-12-25 |

## Confirm before relying on these

- **"primary" means the linked page is the official publisher's and was read.** Where another
  document supports part of an entry, it is named below.
  The Ontario and Australia pages were read through an extraction tool, not word for word.
- **Japan** is the one entry without an official source: the page is from WAIC, the committee that
  works on the standard. The text of JIS X 8341-3 was not read.
- **EU:** the Official Journal cites EN 301 549 V3.2.1 (WCAG 2.1) for the Web Accessibility
  Directive only, so `eu-en-301-549` covers just that. The Accessibility Act (`eu-eaa`) names
  neither WCAG nor EN 301 549, and we found no standard cited for it.
  We found no citation of V4.1.1 (WCAG 2.2) either. The Web Accessibility Directive's dates come
  from [its Article 12](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32016L2102).
- **India:** the October 2026 circular with the current date was read at SEBI. The July 2025
  circular that names WCAG was read in a copy published by an industry association.
- **Canada (federal):** the regulation names CAN/ASC-EN 301 549, not a WCAG version. WCAG 2.1 is
  inferred from the edition that standard is based on, and the reference follows later editions.
- **Israel:** the link is SI 5568 itself, which moves the levels of some criteria. The duty to meet it at AA
  is in [regulation 35A](https://www.gov.il/BlobFolder/guide/accommodating_service_providing_rules/he/sitedocs_service_acessibility_regulations.pdf);
  we did not confirm that this file is the latest consolidated version.
- **Ontario:** 1.2.4 and 1.2.5 are left out for most organizations, but not for the Government of Ontario
  and the Legislative Assembly.
- **Not covered yet:** US state laws (for example Colorado HB21-1110), other Canadian
  provinces, the US Air Carrier Access Act and CVAA, and sector rules such as India's RBI circular.
- **WCAG 3.0** is still a W3C draft and no mandate here references it.
