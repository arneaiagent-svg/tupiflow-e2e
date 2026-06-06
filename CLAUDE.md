# Agent Instructions — tupiflow-e2e

Playwright end-to-end tests for tupiflow first-party plugins. These are
**black-box system tests** against a running deployment — they drive a real
instance over HTTP + browser and assert on the installed/prod build. They do NOT
import plugin or app source.

## Conventions

- **pnpm only.**
- **Playwright** test runner. TypeScript specs; relative imports MUST include the
  explicit `.ts` extension (e.g. `./helpers/env.ts`).
- **No secrets in git.** `e2e/.env` and `.auth/` are gitignored. Never hardcode
  credentials in a spec; read them via `e2e/helpers/env.ts`.
- **No `data-testid` in plugin prod bundles** — select by placeholder, title,
  role, alt, or visible text. Prefer `getByRole`/`getByPlaceholder`/`getByText`.
  If a selector is fragile, leave a comment rather than inventing a testid (we
  can't add testids to a prebuilt bundle).

## Architecture

- `playwright.config.ts` defines projects: `setup` (login) → `preflight`,
  `automated`, `hybrid`. `automated`/`hybrid` depend on `setup` and reuse the
  admin session via `storageState: .auth/admin.json`.
- `baseURL` comes from `E2E_BASE_URL` (default `http://localhost:3000`). The
  config has NO `webServer` — it attaches to an already-running deployment, never
  starts one.
- No retries and `workers: 1` — human-in-the-loop steps must not retry or
  interleave.

## Prerequisites are enforced in two layers

1. `preflight.spec.ts` — a standalone readiness report (`pnpm test:e2e:preflight`)
   that checks everything with soft assertions and prints PASS/FAIL per item.
2. Per-spec `test.beforeEach` guards (from `helpers/preflight.ts`) so each real
   test fails fast with a targeted message before doing expensive work.

Check order, cheapest/most-authoritative first: plugin **installed + enabled +
not pending restart** (`GET /api/plugins`) → route renders / tool configured →
connection running. Always verify install before UI assertions.

## Patterns

- **Human-in-the-loop:** use `humanStep({ instruction, until, timeoutMs })` from
  `helpers/human-step.ts`. It prints a loud instruction and polls `until` for the
  effect. Never assume the test can perform a real-world action (scanning a QR,
  sending a phone message) itself.
- **Inbound-message signal:** whatsapp/telegram inbound messages are verified via
  a `Workflow runs` increment on the telemetry dashboard (`helpers/telemetry.ts`).
  If telemetry isn't available, swap the observable in the `until` callback.
- **Deterministic plugin tests:** prefer the `/tools` page (direct action
  invocation, no LLM) over agent/chat flows when testing whether a plugin works.
  Agent/chat flows are a second-tier integration check and are nondeterministic.

## Adding a plugin spec

1. Create `e2e/<plugin>.spec.ts`.
2. Add a `beforeEach` guard: `await requirePluginInstalled(page, "<plugin>")`
   plus any connection/tool/route checks it needs.
3. Add the plugin to the `PLUGINS` list and relevant checks in
   `preflight.spec.ts`.
4. If it needs a human action, use `humanStep` and place it in the `hybrid`
   project (`testMatch` in `playwright.config.ts`).
5. Run `pnpm exec playwright test --list` to confirm discovery.

## Don't

- Don't add a `webServer` or start the app from tests.
- Don't commit `.env`, `.auth/`, `playwright-report/`, or `test-results/`.
- Don't write tests that depend on data created by another spec; each spec uses
  its own unique tokens/threadIds.
