# Tabstop × React A11y Repairs — Phase 0 discovery and integration proposal

Status: discovery only (M0). No application code was changed for this document.
Date: 2026-12-28. Tabstop inspected at `main` `1cc27ee` (v0.3.2).
Dataset: `Akshayjp11/react-a11y-repairs`, reviewed 2026-12-28 at revision `e97dda7`. That commit is
superseded by v1.0, which updates the card and restyles the component code (exports, arrow
functions, named props types) with every check and the detection baseline unchanged; integration
pins the `v1.0` tag and records the exact commit (see §2.6).

## 1. What exists today

### 1.1 Core architecture (one core, every platform)

TypeScript/Node, ~7,000 lines in `src/`, no LLM dependency anywhere in core,
Playwright optional with DOM fallback. Hard rules in `AGENTS.md` bind any
repair work: never claim WCAG/ADA compliance, never invent alt text/labels/
metrics, deterministic fixes only in core, free MIT core, stable MCP tool
names (add, don't rename), manifest sync across all platform surfaces.

| Module | Role |
|---|---|
| `src/engine.ts` | axe-core (WCAG 2.0–2.2 A+AA) + own checks (headings, landmarks, lang, title, alt, labels, accessible names, link purpose, positive tabindex, focus heuristic) + predicted tab order. `auditHtml`, `auditUrl`, `auditSource` → `AuditReport`. |
| `src/browser.ts` (~1,600 lines) | Optional Playwright/Chromium adapter: real Tab sequence, focus visibility/obscured, target size, traps, mouse-only and keyboard-inoperable detection (`press-keys.ts`), exposed states. |
| `src/types.ts` | Canonical types already: `Issue`, `Cause`, `TabStop`, `Exposed`, `SourceComponent`, `AuditReport`, `PageSetup`, `AuditOptions`. |
| `src/causes.ts` | Groups findings by likely shared cause (same component or same markup kind) — root-cause grouping the plan asks for in Phase 5 already exists. |
| `src/components.ts` | React source mapping: component name, ancestor path, and file/line/column on development builds. Browser mode only. |
| `src/fix.ts`, `src/fix-jsx.ts` | Deterministic fixer (see §1.4). |
| `src/diff.ts`, `src/compare.ts` | Keyboard diff between two page versions; fail kinds lost/trapped/focus/unreachable/inoperable/reordered/incomplete/added. This is the regression-verification primitive. |
| `src/storybook.ts` | Audits every story (Storybook 7+), component mode, causes grouped across stories, concurrency 1–4, incomplete stories reported, never passed. |
| `src/announce.ts` | CLI-only screen-reader announcement check (optional Guidepup peer). Not an MCP tool. |
| `src/standards.ts` | Standards/mandates mapping; explicitly not a compliance verdict. |
| `src/net.ts`, `src/egress.ts` | SSRF guard: refuses non-public addresses incl. redirects/DNS, guard proxy for browser traffic, optional egress proxy. |
| `src/auth.ts`, `src/limits.ts`, `src/jobs.ts` | HTTP auth (hashed access tokens, OAuth), per-client rate/quota limits, isolated job runner with timeout/memory caps. |
| `src/report.ts` | Markdown/JSON reports with honest-limits notes. |

### 1.2 Finding type (already canonical)

`Issue`: `id`, `rule`, `severity` (critical/serious/moderate/minor), `wcag`
(single criterion string), `message`, `selector`, optional `html`, `fix`
(concrete suggested fix text), `source: "axe" | "tabstop"`, plus optional
`cycle` (traps), `name`, `verified` (pressed keys, not inferred),
`outsideStandard`, and `component` (`SourceComponent` with file/line).
`AuditReport` adds score, summary, `byRule`, `causes`, `tabOrder`,
`structure`, `notes` (what was not measured), `walkEnd`, `setup`.

Implication: the plan's proposed `AccessibilityFinding` is mostly a rename of
`Issue`. Do not introduce a parallel finding type; extend `Issue` additively
(e.g. optional `patternId`) or adapt at the boundary. Two real gaps vs the
plan: `wcag` is one criterion, not a list, and there is no stable
cross-version finding identity beyond `id`/`rule`+selector.

### 1.3 MCP tools (7, stable surface)

`audit_url`, `audit_html`, `list_standards`, `keyboard_walkthrough`,
`keyboard_diff`, `audit_storybook`, `suggest_fixes`. Zod input schemas,
markdown or JSON output, all four tool hints explicit (page-loading tools are
not read-only/idempotent because `press_keys` can activate controls;
`list_standards`/`suggest_fixes` are). `announce` is CLI-only.
Transports: stdio and stateless Streamable HTTP (`/mcp`, `/health`), body/
connection/batch caps, host allowlist, auth required before binding publicly,
private-network refusal on HTTP unless explicitly allowed.

### 1.4 Deterministic fixer

`suggest_fixes` / CLI `--fix`: HTML and JSX/TSX (intrinsic elements only,
never components or runtime values, via `@babel/parser`). Applies only safe
fixes: `lang` from language the page already declares, `alt=""` placeholders
flagged `data-tabstop-todo`, label association from placeholder/name,
positive-tabindex neutralisation, `rel="noopener"`. Everything judgment-based
becomes a `todos` entry for a human. Returns text; MCP writes no file.
This is the repair-planning seed: applied vs todo is already the
deterministic/context-dependent/human-content split the plan wants.

### 1.5 CLI

`audit`, `diff`, `announce`, `storybook`, `standards`, `mcp [--http]`.
Exit codes 0 pass / 1 gate failed / 2 usage or could-not-run. `--fix` local
files only, in place, UTF-8 guarded. Page setup options (device, viewport,
wait-for, click, press-keys) shared across audit/diff/storybook.

### 1.6 Skill, manifests, CI, publishing

- `skills/tabstop/SKILL.md` (agentskills.io), version-synced; teaches modes,
  honest limits, shared-cause fixing. `agents/*.agent.md` for Copilot +
  maintainer/builder/reviewer/release-manager repo agents.
- Thin manifests for OpenAI, Claude, Copilot, Cursor, Gemini, VS Code, MCPB,
  official MCP Registry (`server.json`, `io.github.akshayjpatil/tabstop`).
  `scripts/check-manifests.mjs` + tests guard drift — any new MCP tool must
  update every manifest and the skill in the same change.
- CI: Node 22/24 test matrix, dogfood audit, MCPB bundle smoke, keyboard-diff
  GitHub Action sample, Docker job (locked-down Chromium, host refusal,
  auth refusal/token, egress-proxy isolation), browser job with runner
  Chrome; separate screen-reader workflow (NVDA/VoiceOver/Orca).
- Publishing: npm trusted publishing on `v*.*.*` tag, prepublish tests.
  v0.3.2 live on npm. Dataset must not be bundled into the npm package
  (plan principle 2 — agreed; package `files` list is already tight).

### 1.7 Dataset as reviewed (2026-12-28)

535 records, 107 bug patterns (~5 templated variants each — effective
diversity is 107, not 535), train 400 (80 patterns) / test 135 (27 patterns)
split by stable pattern hash so variants never cross splits. MIT (card/
metadata; no standalone LICENSE file yet), Parquet + JSONL + JS source
records, 24 fields incl. `pattern`, `category` (14), `difficulty`,
`detected_by` (axe 75 / both 127 / interaction-only 333), WCAG criteria list,
buggy/fixed code, diff, explanation, demo, tests with pass-before/after,
axe violations before/after, validation struct (axe-core 4.14.1, jsdom,
React 19.3.1), `source`/`source_license` (all original). Executable
verification at build time; AI-written, not human-audited; jsdom cannot
measure layout-dependent rules. Tabstop bench in the dataset repo (Chrome,
before 6 records were corrected): caught 168/199 (84%) of axe-flagged group,
18/330 (5.5%) of interaction group. Downloads 0, likes 1 at review: no
adoption evidence yet, and none should be claimed.

Update for dataset v1.0 (card, LICENSE, and code style varied across records; every record
rebuilt and still passing):

- Standalone `LICENSE` (MIT) added.
- 529 vs 535 explained: 6 named records returned an error in the Chrome run
  and were left out rather than counted as misses.
- Empty fields audited and documented on the card: 51 records (13 patterns)
  have no WCAG criterion because they are axe best-practice or ARIA Authoring
  Practices keyboard bugs; 21 records have no tests because they are axe-only;
  19 "needs review after" results are expected (label-in-name on symbol icon
  buttons, `frame-tested` in jsdom, one out-of-scope `video-caption`).
- Card now states the generation protocol, axe rule set, no assistive
  technology testing, coverage gaps, versions, citation, and that effective
  diversity is 107 patterns.

Detection baseline in this repo: `bench/` (branch `datasets-bench`) runs
tabstop on the dataset and on Veduis's WCAG 2.2 fail/pass pairs. It is the
one home for tabstop's benchmarks; the dataset repo's `tabstop-bench/` is a
frozen record of the numbers on the card. DOM mode, tabstop 0.3.2, all 535:
caught 182 (axe 67/75, both 103/127, interaction 12/333); by pattern, at
least one variant caught in 44 of 107 and every variant in 31.

## 2. Critique of the platform plan

The direction is right and the principles (optional, offline-capable,
untrusted candidates, no auto-publish, benchmark isolation, evidence before
"fixed") match tabstop's existing hard rules. But as written it is roughly
ten milestones of platform before the first user-visible repair loop, and it
re-specifies several things that already exist.

### 2.1 Scope risks

1. **Rehydration is the tail, not the dog.** Capture/curation/publishing
   (Phases 3, 4, 10) only has value once agents actually repair with
   retrieved examples and outcomes accumulate. Building candidate stores,
   contribution pipelines, and dataset release machinery before a single
   retrieval-assisted repair is measured inverts the dependency order.
2. **Parallel schemas.** `AccessibilityFinding`/`RepairExample`/
   `RepairResult` duplicate `Issue`/`Cause`/`AuditReport`/`KeyboardDiff`.
   A second canonical model guarantees drift — the repo's stated top
   maintenance risk. Adapt, don't duplicate.
3. **Nine new MCP tools** (`classify_findings`, `create_repair_plan`, …)
   would more than double the tool surface, every manifest, and directory
   listings, before any is proven. Tool descriptions are what calling
   models read; a bloated surface degrades selection. Start with one.
4. **"Self-evolving" framing overpromises.** With 107 synthetic patterns,
   zero dataset downloads, and no external users contributing outcomes yet,
   the honest near-term claim is "retrieval-assisted repair with verified
   outcomes," not a self-evolving platform. Overclaiming is exactly what
   tabstop's positioning forbids (cf. overlay-widget history in AGENTS.md).
5. **Hosted-service gravity.** Community knowledge service, contribution
   review, dataset releases — each implies moderation, abuse handling,
   licensing review, and privacy liability for a solo maintainer. Local-only
   must remain the default and possibly the whole story for a long time.

### 2.2 Sequencing

Plan order M1 schemas → M2 provider → M3 retrieval → M4 planning → M5
rehydration → … puts infrastructure before evidence. Invert: prove retrieval
helps repairs on the dataset's own test patterns first (offline, no new MCP
tool), then expose the smallest tool, then capture outcomes locally, and only
then consider curation/publishing. Benchmark isolation (§2.4) must be designed
before the first retrieval experiment, not at Phase 8.

### 2.3 Smallest working loop (recommended M1)

One milestone, no new infrastructure, no hosted anything:

1. **Pattern taxonomy mapping (data, not code):** map tabstop `rule` ids +
   axe rule ids → dataset `pattern`/`category` where a true match exists;
   record unmapped rules explicitly. This is the real integration seam and
   its coverage number is the first honest metric. Seed it from the
   `patterns` object that `bench/react-a11y-repairs.mjs` writes: the rules
   observed to separate each pattern's buggy and fixed versions.
2. **Local retrieval:** a `find_repair_examples` capability reading a pinned
   local snapshot of the dataset train split only (JSONL, cached under a
   user cache dir, revision recorded), deterministic metadata ranking
   (pattern > category > WCAG > component behaviour). No vector search, no
   network at query time; snapshot fetch is an explicit user action.
3. **Skill-first workflow:** teach the existing Agent Skill: audit →
   group by cause → retrieve examples for the cause → agent proposes minimal
   patch → human approves → `keyboard_diff` + re-audit verify → report
   fixed-verified / unverified / regression using existing diff fail kinds.
4. **Measure:** run the loop against held-out test-split patterns as
   fixtures (agent never sees test records via retrieval) and report
   verified-repair rate vs the same agent without retrieval. Score a repair
   with the dataset's own runner (`harness.mjs`: jsdom, axe, user-event
   behaviour and functional tests) rather than rebuilding it in tabstop.
   Test patterns never appear in train by construction, so the `pattern` key
   in the ranking never matches there: M2 measures transfer by category,
   WCAG criterion and component behaviour, and 51 records have no WCAG
   criterion. Report it that way. If retrieval
   doesn't move the number, stop and fix taxonomy/examples before building
   anything else.

Only after that: expose retrieval as one MCP tool; add local candidate
capture (append-only JSONL, opt-in, source-code-free by default: rule,
pattern, outcome, verification evidence — not the user's code); defer
curation/publishing/contribution until candidate volume justifies it.

### 2.4 Privacy

Plan's defaults are correct and should be hard requirements, not options:
opt-in capture, local-only default, never upload source code/URLs/secrets,
secret scanning before any contribution, explicit release process. Two
additions: (a) even metadata (component names, file paths, selectors) can
identify a proprietary app — candidate records need a sanitisation pass and
a human-readable preview before any contribution; (b) MCP interaction capture
on a hosted server would contradict the current privacy posture
(`docs/privacy.md`) — rehydration capture, if ever built, belongs in the
local CLI/stdio path only, never the hosted HTTP server.

### 2.5 Benchmark isolation

The dataset's pattern-hash split is a good start, but the test split is
public in-repo with fixed code and tests: it is a training/eval resource,
not a protected benchmark. Consequences: retrieval corpus = train split
only, pinned by revision; any "verified repair rate" measured on test
patterns must disclose that patterns (not records) were the holdout and that
the same generator produced both splits; a credible future benchmark needs
fresh patterns generated after a freeze date, or human-authored cases, kept
out of retrieval until after evaluation. Benchmark-derived candidates must
never enter retrieval for the same evaluation version (plan §12 — agreed,
and it must apply from the first experiment).

### 2.6 Dataset fixes before integration

Add standalone LICENSE file; explain tabstop-bench 529 vs 535; audit rows
with empty WCAG criteria or zero tests; add citation/versioning and
generation-protocol documentation; state effective diversity (107 patterns)
plainly. Done on the card for v1.0 (see §1.7). Pin integration to the
`v1.0` tag and record the exact commit the Hub serves in every report, never
floating `main`; `bench/` already does both.

## 3. Proposed architecture (minimal)

```text
existing audit (engine/browser/storybook)
  -> Issue[] + Cause[]            (existing types, unchanged)
  -> rule->pattern taxonomy map   (new data file, versioned)
  -> local retrieval over pinned train-split snapshot (new, optional)
  -> compact example context to coding agent (skill workflow)
  -> human-approved patch by agent (tabstop never edits app source via MCP)
  -> verify: re-audit + keyboard_diff (existing)
  -> outcome record, local opt-in JSONL (later; metadata only)
```

New code, when approved: `src/knowledge.ts` (snapshot load + deterministic
ranking), taxonomy data, one MCP tool `find_repair_examples`, skill update,
manifest sync. No LLM in core, no embeddings, no server, no dataset in npm.

## 4. Milestones (revised)

| Milestone | Deliverable | Gate |
|---|---|---|
| M0 | This document | — |
| M1 | Taxonomy map + coverage report; dataset fixes (§2.6) | Coverage number known |
| M2 | Local retrieval + skill loop; measured vs no-retrieval on held-out patterns, scored with the dataset's harness | Verified-repair rate improves on unseen patterns (category/WCAG transfer, not pattern match), or stop |
| M3 | `find_repair_examples` MCP tool + manifest/skill sync | M2 gate passed |
| M4 | Local opt-in outcome capture (metadata only) | Privacy review |
| M5 | Benchmark freeze: fresh patterns, isolation rules, methodology doc | Before any public benchmark claim |
| Later | Curation, contribution, dataset releases | Only if candidate volume + maintainer capacity justify |

## 5. Non-goals for now

Centralized knowledge service; automatic publishing of interactions;
vector/semantic retrieval; nine-tool MCP expansion; training/tuning models;
claiming WCAG/ADA compliance or dataset adoption; modifying the Hugging Face
dataset or releasing npm without explicit approval.
