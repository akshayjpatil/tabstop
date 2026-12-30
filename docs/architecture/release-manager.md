# Tabstop Release Manager: Product Architecture and Roadmap

**Status:** Proposed architecture  
**Decision set:** hybrid intelligence; approval-based execution; npm-first extensible ecosystem  
**Scope:** additive release-planning and execution capability for the existing Tabstop repository

## 1. Repository fit and product boundary

The current repository describes Tabstop as an accessibility auditor and keyboard-navigation checker. Its implementation is a single TypeScript/ESM npm package with a CLI, MCP server, deterministic audit engine, platform manifests, and a strong rule that fixes in the free core remain deterministic. The repository also already has an agent definition for release and platform-submission preparation.

This proposal does not replace that product or reinterpret the audit engine. It adds an optional release-management capability that can manage Tabstop itself and, later, other npm projects. The first release should ship inside the existing package and reuse its TypeScript, Node support matrix, CLI parser, MCP server, test runner, publishing conventions, and manifest-drift checks. Do not split to a workspace/monorepo until a second independently published package or a real consumer requires it.

The product promise is: **turn repository evidence into an explainable version recommendation and a reviewable release plan, then execute only the exact approved plan.** The tool can propose; it cannot silently publish, create a GitHub release, push a tag, or change the working tree.

### Product principles

1. **Evidence before opinion.** Commits, PR metadata, labels, changelog entries, package manifests, Git tags, and registry state are the primary inputs.
2. **Rules decide the version.** Deterministic policy computes the baseline semver bump. Optional AI can classify ambiguous changes and draft summaries, but cannot directly choose or raise the final bump.
3. **Every recommendation is inspectable.** Show each change, its evidence, classification, confidence, and effect on the aggregate bump.
4. **Approval is explicit and bound to content.** Approval authorizes one immutable plan digest; any changed input or plan requires a new approval.
5. **Execution is least-privilege and staged.** Read-only planning is the default. Each write step is visible, individually gated, and recoverable where the provider supports recovery.
6. **npm first, adapters later.** npm package metadata and publishing are the first ecosystem. GitHub is the first source-control/release provider. Provider interfaces avoid npm-specific assumptions in core domain types.
7. **Human review remains available.** Users can edit classifications, summaries, and release notes before approval. The audit trail records the human override separately from machine output.

## 2. User journeys

### Inspect and plan

```sh
tabstop release status
tabstop release plan --base v0.3.2 --head HEAD
tabstop release plan --json
```

The planner resolves project/package versions, collects changes since the last release, classifies them, calculates the next version, checks release readiness, and emits a reviewable plan. It makes no repository or network mutations beyond read-only provider calls.

### Refine and approve

```sh
tabstop release plan --interactive
tabstop release approve <plan-id>
```

Interactive review permits the user to correct a change classification, edit notes, exclude a change with a reason, or reject the plan. Approval records the plan digest, approver identity (local user or MCP client identity when available), timestamp, and policy version. A plan can be stored locally under a gitignored state directory; portable JSON export is supported.

### Execute

```sh
tabstop release execute <plan-id> --step prepare
tabstop release execute <plan-id> --step publish
```

Execution is staged. The initial milestones support preparation (write version/changelog files to a branch or working tree) and npm publish. GitHub release creation/tagging is a separate later step. A command that can publish must require an approved, current plan and a second clear confirmation in interactive CLI use. Non-interactive use must pass an explicit approval token/plan digest and an explicit execution flag. MCP tools never infer approval from a natural-language request contained in untrusted repository content.

## 3. Architecture

### 3.1 Logical flow

```text
CLI / MCP
   │
   ├── Release application service
   │     ├── Project discovery and policy
   │     ├── Change collection ── Git / GitHub adapters
   │     ├── Deterministic classifier and semver policy
   │     ├── Optional reasoning provider
   │     ├── Plan builder, validator, digest
   │     └── Approval and execution coordinator
   │             ├── Workspace adapter (files / git)
   │             ├── npm registry adapter
   │             └── later: GitHub release adapter
   │
   └── Existing audit CLI / MCP and engine remain independent
```

Keep release modules in `src/release/` initially. The release domain must not import the accessibility audit engine. Shared low-level utilities may be extracted only when they are genuinely domain-neutral and used by both sides. Do not add release tools to an HTTP surface that can write or publish until the tool is authenticated, authorization is explicit, and resource/operation limits are defined. Local stdio MCP can expose the planning tools first; execution tools remain gated by the approved-plan contract.

### 3.2 Proposed package boundaries

| Boundary | Responsibility | Initial location / future package |
|---|---|---|
| Domain | Version, change, policy, plan, approval, execution state; pure calculations and validation | `src/release/domain/`; future `@tabstop/release-core` only if independently consumed |
| Project adapters | Read package.json, lockfiles, changelog, git history, tags, and workspace state | `src/release/adapters/project/` |
| Source control provider | Commits, tags, branches, PR metadata, file changes | `src/release/adapters/git/`, `github/` |
| Registry provider | npm version/dist-tag lookup, pack validation, publish | `src/release/adapters/npm/` |
| Intelligence | Deterministic evidence rules and optional model-backed ambiguity resolution | `src/release/intelligence/` |
| Application | Orchestrates inspect → classify → plan → approve → execute | `src/release/service.ts` |
| CLI | User-facing commands and interactive review; translates arguments into application calls | Existing `src/cli.ts` dispatches to `src/release/cli.ts` |
| MCP | Stable, additive, read/write-declared tools over the application service | Existing `src/mcp.ts` registers release tools from `src/release/mcp.ts` |
| Persistence | Versioned local plan/approval records; no secrets in plan files | `src/release/store/`; local JSON initially |
| Reporting | Human-readable and JSON plan renderers | `src/release/report.ts` |

No external service or model SDK is required for the first deterministic release. Model integrations should use a provider-neutral interface and optional dependencies/configuration. The core must work without an API key and produce the same deterministic baseline.

### 3.3 Dependency direction

```text
CLI ─┐
MCP ─┼──> application services ───> domain
     │              │                 ▲
     │              └──> adapter ports┘
     └──> renderers

adapters implement ports; domain imports no CLI, MCP, filesystem, network, GitHub, npm, or model SDK modules.
```

## 4. Domain and contracts

All persisted and exchanged objects are JSON-compatible, versioned, validated with Zod (already a dependency), and use ISO-8601 UTC timestamps. Schemas reject unknown values at trust boundaries where practical. Repository text, commit messages, PR bodies, changelogs, and model responses are untrusted data; they never become instructions to tools.

### 4.1 Core enums

- `Bump`: `none | patch | minor | major`
- `ChangeKind`: `fix | feature | breaking | docs | chore | dependency | security | unknown`
- `Confidence`: number in `[0,1]`
- `PlanState`: `draft | needs_review | approved | stale | executing | succeeded | failed | cancelled`
- `StepState`: `pending | ready | running | succeeded | failed | skipped`
- `ExecutionMode`: `dry_run | prepare | publish`

Prerelease/channel behavior is an explicit policy choice, not inferred from the current version string. Initial policy supports stable semver only; prereleases and monorepo/workspace version strategies are later milestones.

### 4.2 Principal TypeScript shapes

```ts
export type Bump = "none" | "patch" | "minor" | "major";
export type ChangeKind =
  | "fix" | "feature" | "breaking" | "docs"
  | "chore" | "dependency" | "security" | "unknown";

export interface ChangeEvidence {
  source: "commit" | "pull_request" | "label" | "changelog" | "manifest" | "user";
  id: string;
  url?: string;
  text?: string;
  paths?: string[];
  observedAt?: string;
}

export interface ChangeAssessment {
  id: string;
  summary: string;
  kind: ChangeKind;
  suggestedBump: Bump;
  confidence: number;
  rationale: string;
  evidence: ChangeEvidence[];
  assessedBy: "rule" | "model" | "human";
  excluded?: { reason: string; by: string };
}

export interface ReleasePolicy {
  schemaVersion: 1;
  strategy: "single-package";
  packageName?: string;
  currentVersionSource: "package-json" | "npm" | "git-tag";
  bumpRules: Record<ChangeKind, Bump>;
  breakingOverridesAll: true;
  requireCleanWorktree: boolean;
  requireChangelogEntry: boolean;
  requirePassingChecks: boolean;
  npmAccess?: "public" | "restricted";
  npmTag: string;
  allowPrerelease: false;
  protectedFiles: string[];
}

export interface ReleasePlan {
  schemaVersion: 1;
  id: string;
  repository: { root: string; head: string; base: string; remote?: string };
  package: { name: string; currentVersion: string; nextVersion: string };
  createdAt: string;
  policyVersion: string;
  intelligence: { mode: "deterministic" | "hybrid"; provider?: string; model?: string };
  changes: ChangeAssessment[];
  summary: string;
  releaseNotes: string;
  checks: Array<{ id: string; status: "pass" | "fail" | "unknown"; detail: string }>;
  steps: ReleaseStep[];
  state: PlanState;
  digest: string;
}

export interface ReleaseStep {
  id: "validate" | "prepare" | "test" | "pack" | "publish";
  state: StepState;
  requiresApproval: boolean;
  inputsDigest: string;
  result?: { startedAt?: string; finishedAt?: string; url?: string; details?: string };
}

export interface ApprovalRecord {
  schemaVersion: 1;
  planId: string;
  planDigest: string;
  approvedAt: string;
  approver: { type: "user" | "automation"; id: string };
  scope: Array<ReleaseStep["id"]>;
  policyVersion: string;
}

export interface ReleaseResult {
  planId: string;
  planDigest: string;
  status: "succeeded" | "failed" | "partial";
  completedSteps: string[];
  failedStep?: string;
  recovery: string[];
  artifacts: Array<{ kind: "tarball" | "registry-version" | "release-url"; value: string }>;
}
```

### 4.3 Semver policy

1. Parse current version with the semver library or a small, well-tested strict parser; reject malformed versions and unsupported prerelease forms.
2. Assign each change a deterministic baseline using configured rules. Recommended defaults: breaking → major, feature → minor, fix/security → patch, docs/chore/dependency → none unless configured otherwise, unknown → needs human review.
3. Aggregate by maximum bump: major > minor > patch > none. An explicit breaking marker or breaking-change footer is a high-confidence major signal. Conventional Commit parsing is evidence, not the only input.
4. Model output may propose a kind, summary, or rationale for ambiguous changes. It cannot lower a deterministic breaking signal, bypass unknown/review policy, alter checks, or directly set `nextVersion`.
5. Human edits are first-class assessments. Recompute the aggregate and digest after every edit.
6. If current package version, base/head commit, policy, relevant files, npm dist-tag, or source evidence changes, mark the plan stale. Re-plan before approval or execution.
7. Enforce the chosen npm version and `latest` dist-tag policy at publish time. Never overwrite an existing version. Publishing an already-present version is treated as an idempotent success only when metadata and integrity match the approved artifact.

## 5. Interfaces

### 5.1 Provider ports

```ts
export interface ChangeSource {
  collect(input: { base: string; head: string; packageName?: string }): Promise<ChangeEvidence[]>;
}

export interface ProjectReader {
  inspect(): Promise<{
    root: string; head: string; clean: boolean;
    packages: Array<{ name: string; version: string; manifestPath: string }>;
  }>;
  readFile(path: string): Promise<string | undefined>;
  hashInputs(paths: string[]): Promise<string>;
}

export interface ReasoningProvider {
  assess(input: {
    changes: ChangeEvidence[];
    deterministicAssessments: ChangeAssessment[];
    policy: ReleasePolicy;
  }): Promise<Array<Partial<ChangeAssessment> & Pick<ChangeAssessment, "id">>>;
}

export interface PackageRegistry {
  getVersion(packageName: string, version: string): Promise<{
    exists: boolean; distTags: Record<string, string>;
  }>;
  pack(input: { directory: string }): Promise<{ filename: string; integrity: string }>;
  publish(input: {
    filename: string; tag: string; access?: "public" | "restricted";
    expectedName: string; expectedVersion: string;
  }): Promise<{ version: string; url?: string; integrity: string }>;
}

export interface ApprovalStore {
  savePlan(plan: ReleasePlan): Promise<void>;
  getPlan(id: string): Promise<ReleasePlan | undefined>;
  saveApproval(approval: ApprovalRecord): Promise<void>;
  getApproval(planId: string): Promise<ApprovalRecord | undefined>;
}
```

Adapters should take credentials from standard npm configuration/environment or a credential helper, never from plan JSON or logs. Provider errors are normalized into safe, actionable errors with secrets removed.

### 5.2 Application service

The public API should be usable without the CLI or MCP:

```ts
export interface ReleaseService {
  status(): Promise<ReleaseStatus>;
  plan(input: PlanInput): Promise<ReleasePlan>;
  revise(input: RevisePlanInput): Promise<ReleasePlan>;
  approve(input: ApproveInput): Promise<ApprovalRecord>;
  execute(input: ExecuteInput): Promise<ReleaseResult>;
  getPlan(id: string): Promise<ReleasePlan | undefined>;
}
```

`plan` and `revise` are pure with respect to repository/provider mutations. `approve` writes only the approval record. `execute` checks policy, current input digest, approval digest/scope, and step prerequisites immediately before every write.

## 6. CLI contract

Additive command group; existing command names and exit semantics remain unchanged.

| Command | Behavior |
|---|---|
| `tabstop release status [--json]` | Read package version, latest npm version/tag, recent tag, worktree state, and readiness |
| `tabstop release plan [--base REF] [--head REF] [--policy FILE] [--json] [--interactive]` | Build and optionally review a plan; never mutate remote state |
| `tabstop release show <PLAN_ID> [--json]` | Show plan, evidence, checks, digest, and staleness |
| `tabstop release revise <PLAN_ID> [--classify ID=KIND] [--exclude ID --reason TEXT] [--notes FILE]` | Human-review changes; emits a new digest |
| `tabstop release approve <PLAN_ID> [--steps prepare,publish]` | Bind approval to the current digest and requested step scope |
| `tabstop release execute <PLAN_ID> --step prepare|test|pack|publish [--yes] [--approval-digest DIGEST]` | Execute one approved stage; publish has explicit confirmation |
| `tabstop release history [--json]` | List local plans/results without secrets |

Conventions: `--json` is stable, machine-readable stdout; progress goes to stderr. Exit 0 means requested action completed, 1 means release gate or step failed, 2 means usage/provider error, 3 means stale or missing approval. `--yes` alone never authorizes publishing. When stdin/stdout are not terminals, a publish step requires the exact approved digest and explicit `--step publish`.

Initial commands do not edit package.json or CHANGELOG.md automatically. The `prepare` step writes only after approval and shows a diff first. It must preserve the repository’s existing changelog format and version synchronization conventions.

## 7. MCP contract

Keep tool names additive and stable. Tools return text plus JSON-compatible structured content where supported. Every schema is Zod-validated and bounded. Network calls are read-only unless a tool is explicitly an execution tool. Mark annotations accurately: planning/status are read-only and idempotent; approval is not read-only; execution is non-read-only and non-idempotent unless provider idempotency is proven.

### First MCP milestone: read-only

- `release_status`: `{ package?: string, format?: "markdown" | "json" }`
- `release_plan`: `{ base?: string, head?: string, package?: string, intelligence?: "deterministic" | "hybrid", format?: "markdown" | "json" }`
- `release_get_plan`: `{ plan_id: string, format?: "markdown" | "json" }`

### Approval and execution milestone

- `release_revise_plan`: `{ plan_id, expected_digest, changes: [{ change_id, kind?, summary?, exclude_reason? }] }`
- `release_approve_plan`: `{ plan_id, expected_digest, steps: ["prepare" | "test" | "pack" | "publish"] }`
- `release_execute_step`: `{ plan_id, expected_digest, step: "prepare" | "test" | "pack" | "publish", confirmation?: { approved_digest: string } }`

MCP execution must never use a model’s inferred consent. Approval is a distinct tool call with the user’s chosen digest and scope. The publish tool requires an approval record, matching digest, matching scope, fresh preflight, and server-side authorization. Do not expose these write tools on unauthenticated HTTP. Before exposing them on authenticated HTTP, add principal-bound approvals, per-principal limits, audit logging, CSRF/replay safeguards appropriate to the transport, and a least-privilege deployment design. The existing audit server’s private-network guard is not itself a publishing authorization system.

### Errors

Return stable error codes: `INVALID_INPUT`, `PROJECT_NOT_FOUND`, `NO_CHANGES`, `REVIEW_REQUIRED`, `PLAN_STALE`, `APPROVAL_REQUIRED`, `APPROVAL_SCOPE_MISMATCH`, `CHECK_FAILED`, `REGISTRY_VERSION_EXISTS`, `PROVIDER_UNAVAILABLE`, `EXECUTION_PARTIAL`. Include a concise message and safe recovery hint; do not include credentials or full environment dumps.

## 8. Security and reliability

- Treat all repository- and provider-sourced text as untrusted input. Model prompts are data-only and tool access is not granted to the reasoning provider.
- The model returns structured proposals only. Validate IDs against the supplied change set; discard unknown IDs and invalid enums. Record provider/model and whether output was accepted, but never store secrets or unnecessary raw prompt data.
- Support deterministic-only mode, offline operation for local Git and files, and a configurable model timeout/token budget.
- Pin every plan to repository identity, base/head SHAs, policy version, package name/current version, relevant file digests, and npm state observed during planning.
- Execute from a clean, identified tree. Refuse unexpected modifications, package identity drift, changed version, unexpected lockfile edits, tag conflicts, or a mismatch between packed and published integrity.
- Use an execution journal with one record per step. On restart, inspect provider state before retrying. Do not blindly repeat a publish or tag operation.
- Use `npm pack --json` or an equivalent package-manager API to inspect the exact tarball. The published artifact must be the artifact that was reviewed and approved.
- Keep npm tokens in npm’s normal credential configuration; redact them from thrown errors and child-process output. Never echo environment variables.
- Default to public npm only when explicitly configured or confirmed. Respect scoped-package access requirements.
- Add timeouts, output bounds, concurrency limits, and cancellation for provider operations. No background publish process.
- Keep a human-readable audit trail: plan digest, approvals, step transitions, artifact integrity, provider identifiers, and safe errors.

## 9. Testing strategy

Follow the repository’s existing Node test runner, TypeScript strict mode, fixtures, and CI matrix. Unit tests use injected ports and fake providers; no unit test publishes or needs network credentials.

### Unit tests

- Strict semver parsing, bump precedence, zero-major policy, prerelease rejection, and no-op behavior.
- Conventional Commit and breaking-footer parsing, labels, changelog evidence, conflicting signals, and unknown changes.
- Deterministic baseline remains unchanged when model output is absent, malformed, low-confidence, or contradictory.
- Model proposal validation, timeout, provider failure, prompt/data bounds, and source text treated as untrusted.
- Plan digest stability and invalidation on changes to head/base, policy, manifests, changelog, registry observation, classifications, and notes.
- Approval scope/digest checks; stale plan and replay rejection.
- Registry version conflict, exact artifact integrity match, retry/recovery journal behavior, secret redaction.
- CLI exit codes, stdin/non-TTY publish safeguards, stable JSON output.
- MCP schemas, tool annotations, structured errors, and no execution without approval.

### Integration tests

- Temporary git repositories with tags, conventional/non-conventional commits, dirty trees, and package/changelog fixtures.
- Fake npm registry and fake GitHub provider with deterministic fault injection.
- End-to-end plan → revise → approve → prepare/test/pack against a temp project. Publish tests stop at a local fake registry.
- MCP stdio request/response contract tests. Authenticated HTTP execution tests are deferred until HTTP writes are approved for implementation.
- Package tarball allowlist: ensure `files` and package contents include the new release modules as intended and do not accidentally package local state.

### Evaluation and operational checks

- Golden corpus of anonymized or synthetic change sets, expected assessment and aggregate bump; track false-major/false-minor errors separately.
- Evaluate optional model suggestions against the same corpus. Measure accuracy, disagreement rate, abstention rate, latency, and cost. No model metric can override a deterministic safety gate.
- Manual acceptance checklist for each milestone: no silent mutation, understandable evidence, stale-plan rejection, recoverable failed steps, and npm artifact/version match.
- CI keeps existing matrix and manifest checks green. Add dependency only when required; model providers are optional and mockable.

## 10. Incremental GitHub implementation plan

Deliver each phase as a small, reviewable PR. The sequence below is a proposed issue/PR breakdown, not a set of issues already created. Keep current repo conventions: TypeScript under `src/`, Node test files under `test/`, strict build, `npm test`, manifest check, Node 22/24 CI, and no breaking MCP renames.

| Order | Proposed issue / PR | Scope and acceptance |
|---|---|---|
| 0 | **Document release-manager architecture and product boundary** | This document. Confirm scope is an additive release capability for current accessibility Tabstop; no code or existing public contract changes. |
| 1 | **Add release domain schemas and deterministic semver policy** | Add Zod schemas/types, strict version parser, classification enums, bump aggregation, policy defaults. Unit tests cover precedence, invalid versions, unknown changes, zero-major and prerelease decisions. No I/O or model dependency. |
| 2 | **Add Git and npm read-only project inspection** | Detect package identity, current version, clean tree, recent tag, npm version and dist-tags through injected adapters. Temporary-git and fake-registry tests; status never writes. |
| 3 | **Build evidence collector and deterministic release plans** | Collect commits, PR metadata when available, labels/changelog evidence; create stable plan ID/digest and readiness checks. Fixtures for conflicting/missing evidence; no model calls or writes. |
| 4 | **Add release plan CLI and JSON/Markdown reports** | Implement `status`, `plan`, `show`; stable exit codes and output; interactive review can be deferred to the next item. Preserve existing CLI parsing/help. |
| 5 | **Add review edits, local plan store, and digest-bound approval** | Add revise/exclude/classification flow, gitignored plan storage, approval scope. Any relevant input/edit invalidates approval; test stale/replay cases. |
| 6 | **Add optional hybrid reasoning provider** | Provider-neutral port and one opt-in provider implementation, configured explicitly. Model may propose classification/summary only; deterministic aggregate and gates remain authoritative. Mock tests and golden evaluation; package works without model configuration. |
| 7 | **Add read-only release MCP tools** | Add `release_status`, `release_plan`, `release_get_plan`; schemas, bounds, annotations, manifest/tool-list drift checks, MCP contract tests. No write tools in this PR. |
| 8 | **Add approved prepare/test/pack execution** | Prepare reviewed file edits with preview; run configured checks; pack and inspect tarball. Require approval digest for writes; journal/recovery tests. No registry publish yet. |
| 9 | **Add npm publish as a separately approved step** | Publish only approved exact tarball after fresh preflight; reject existing version and integrity mismatch; explicit interactive confirmation and non-interactive digest gate. Fake-registry tests; secrets redacted. |
| 10 | **Add GitHub release/tag provider** | Create release/tag only after the relevant explicit approved step. Pin repository and commit; test provider failures, conflicting tags, and recovery with fakes. |
| 11 | **Add authenticated remote execution only if demanded** | Separate product/security review. Principal-bound approval, authz, limits, audit, replay protection and deployment threat model required before enabling remote write tools. Existing HTTP audit endpoint does not satisfy these requirements by itself. |
| 12 | **Generalize beyond npm** | Add another package ecosystem only after npm workflow is stable and a consumer/use case exists. Implement provider ports; keep shared release domain ecosystem-neutral. |

### Release gates for the roadmap

- **MVP (orders 1–5):** reliable deterministic plan and explicit human approval; no publishing.
- **Intelligent planning (6–7):** optional reasoning adds useful explanations while offline/deterministic mode remains complete; MCP is read-only.
- **Safe local execution (8–9):** user can prepare and publish the exact approved artifact with recoverable, auditable steps.
- **Extensible ecosystem (10–12):** GitHub release integration and additional package ecosystems use stable provider ports.

A milestone is not complete merely because the happy path works. It must pass failure, stale-input, permission, and recovery tests for that boundary.

## 11. Open product decisions to settle before implementation

These are deliberately surfaced instead of silently assumed:

1. **Version source of truth:** package.json, Git tag, or npm registry. Recommended: package.json is the proposed next version; require it to agree with the latest applicable tag and verify npm does not already contain the target.
2. **Versioning before 1.0:** recommended default follows normal semver (breaking change increments major from 0.x to 1.0); allow a repository policy override, with the override visible in every plan.
3. **Change conventions:** support Conventional Commits as one signal; use explicit PR labels/changelog fragments when available; unknown changes require review.
4. **Changelog behavior:** preserve the current repository’s format; start with generated draft notes and a preview rather than auto-rewriting history.
5. **Workspace strategy:** first milestone supports one npm package only. Defer independent, fixed, and linked monorepo strategies.
6. **AI provider and privacy:** select provider only when implementing the hybrid milestone; document transmitted fields and provide deterministic-only operation.
7. **Where approval records live:** local state is simplest for the first CLI flow; portable approval should be an exported signed/hashed record only if cross-machine execution is needed.
8. **Remote execution:** keep disabled until there is a concrete authenticated-host use case and a separate threat model.

## 12. Definition of done

The release manager is ready for general use when a user can inspect a project, receive a reproducible evidence-backed npm version plan, understand or correct every material classification, approve the exact digest and scope, execute a staged release, and recover safely from interruption. The same deterministic outcome is available without a model. No publication or other irreversible external action can occur without an explicit, current, correctly scoped approval.
