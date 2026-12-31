# Benchmarks

Scripts that measure how well tabstop **detects** known accessibility bugs, using public datasets on
Hugging Face. They don't measure repair. Repair is planned separately in
[`docs/architecture/repair-integration.md`](../docs/architecture/repair-integration.md), and this
folder is the one place tabstop's benchmarks live. The `tabstop-bench/` folder in the dataset repo is
a frozen record of the numbers published on the dataset card.

The test split of React A11y Repairs is for evaluation only. It must never become a source of repair
examples, or any later repair benchmark on it would be measuring recall of its answers. They live
outside `src/`, are not part of the npm package and add no dependency: they use tabstop's own
build (`dist/`) and the dev dependencies (esbuild, React) that the tests already install.

The numbers they print are measurements of tabstop against one dataset. They are not a statement
that any page conforms to WCAG, the ADA or any other standard.

```bash
npm ci && npm run build
npm run bench:repairs                    # React A11y Repairs, DOM mode, test split
npm run bench:repairs -- --split all     # all 535 records
TABSTOP_CHROMIUM_PATH=/path/to/chrome npm run bench:repairs -- --mode browser --split all
npm run bench:wcag-pairs                 # WCAG 2.2 fail and pass pairs, DOM mode
TABSTOP_CHROMIUM_PATH=/path/to/chrome npm run bench:wcag-pairs -- --mode browser
```

Each script downloads the dataset's JSON Lines files from the Hub (public, no token), keeps a
copy in `bench/out/`, and writes a JSON report there with one row per record. Options:

| Option | Meaning |
|---|---|
| `--mode dom\|browser` | DOM mode needs no browser. Browser mode renders in Chromium and uses press-keys |
| `--revision <rev>` | Tag or commit of the dataset repo. React A11y Repairs defaults to the `v1.0` tag; the WCAG pairs default to `main`. Each report records the exact commit the Hub served |
| `--data <folder>` | Read the same files from a local folder instead of the Hub |
| `--limit <n>` | Only the first n records |
| `--split test\|train\|all` | React A11y Repairs only. Default `test` |
| `--out <folder>` | Where the report goes. Default `bench/out` |

DOM mode renders the React A11y Repairs records by evaluating their component and demo code in
Node. It checks the SHA-256 of the pinned `v1.0` files before rendering and stops if the files
differ. A different revision or a local `--data` folder requires the explicit `--trust-code`
option because that code runs with the benchmark process's privileges. Use `--mode browser` to
evaluate React code inside Chromium instead. WCAG pairs contain HTML snippets and do not execute
dataset JavaScript in Node.

## How a record is scored

- **Caught:** tabstop reports a rule on the broken version that it does not report on the
  corrected one.
- **Corrected version still flagged:** the corrected version has a critical or serious issue.
  The datasets' authors verified that their corrected versions pass axe-core and their own
  tests, so these are candidates for false positives, to be looked at one by one.

## Rule-to-pattern map

The React A11y Repairs report has a `patterns` object: for each of the 107 bug patterns, the rules
that fired on its buggy versions and not on its fixed ones, and how many of its variants were caught.
`pattern_coverage` sums it up. In DOM mode on v1.0, tabstop 0.3.2 caught at least one variant in 44
of 107 patterns and every variant in 31. This is the observed starting point for the taxonomy map in
milestone M1 of the repair-integration plan.

## Datasets

| Dataset | Licence | What it tests in tabstop |
|---|---|---|
| [Akshayjp11/react-a11y-repairs](https://huggingface.co/datasets/Akshayjp11/react-a11y-repairs) | MIT | `audit_html`, `audit_url` and press-keys on 535 React components with verified bugs and fixes. 333 bugs show only when the component is used, which is where tabstop's keyboard checks can grow |
| [VeduisWeb/wcag-2-2-html-fail-pass-pairs](https://huggingface.co/datasets/VeduisWeb/wcag-2-2-html-fail-pass-pairs) | CC BY 4.0, by Veduis | `audit_html` recall and false positives on 64 fail and pass pairs over 36 WCAG 2.2 criteria, grouped by how the authors found each failure (axe, a scripted check, or by hand) |

Other public datasets that fit, not wired in yet:

| Dataset | Licence | Possible use |
|---|---|---|
| [VeduisWeb/wcag-2-2-accessibility-remediation-prompts](https://huggingface.co/datasets/VeduisWeb/wcag-2-2-accessibility-remediation-prompts) | CC BY 4.0 | 64 broken snippets with reference fixes, to score `suggest_fixes` and `tabstop fix` |
| [VeduisWeb/wcag-2-2-success-criteria](https://huggingface.co/datasets/VeduisWeb/wcag-2-2-success-criteria) | CC BY 4.0 | All WCAG 2.2 criteria with which ones automation can reach, to check the "not checked" notes in reports |
| [VeduisWeb/ada-web-accessibility-regulatory-timeline](https://huggingface.co/datasets/VeduisWeb/ada-web-accessibility-regulatory-timeline) | CC BY 4.0 | Sourced legal deadlines, as a second source when `src/standards.ts` is reviewed |
| [GarethFW/Implementing_the_EU_Web_Accessibility_Directive_and_EN301549](https://huggingface.co/datasets/GarethFW/Implementing_the_EU_Web_Accessibility_Directive_and_EN301549) | MIT | EN 301 549 text, as a second source for the European entries in `list_standards` |
| [MHkhan50/a11ybridge-web-agents](https://huggingface.co/datasets/MHkhan50/a11ybridge-web-agents) | CC BY 4.0 | 168 small pages with controlled defects (unnamed buttons, unlabeled fields, wrong roles) |
| [LLM4APR/A11YBench](https://huggingface.co/datasets/LLM4APR/A11YBench) | MIT | 60 real web projects with violations found by IBM's checker; lists the projects rather than the pages, so it needs each project built first |

Credit for the CC BY 4.0 datasets goes to their authors, as linked above. The scripts download
them at run time; no copy of their data is kept in this repository.
