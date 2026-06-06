# tupiflow-e2e

End-to-end tests for [tupiflow](https://github.com) first-party plugins, run
with [Playwright](https://playwright.dev) against a **running deployment**.

These are black-box system tests: they drive a real instance over HTTP + the
browser and assert on the installed/prod build. They do **not** import plugin or
app source, so the same suite can target local, staging, or prod by changing one
env var (`E2E_BASE_URL`).

## What it covers

| Spec | Plugin | Kind |
|---|---|---|
| `memory.spec.ts` | memory | Deterministic — invokes `memory_save`/`memory_search` directly via `/tools` (no LLM, no agent). |
| `memory-agent.spec.ts` | memory | Integration — recall through a real agent in `/chat`. Skipped unless `E2E_MEMORY_AGENT` is set. |
| `kanban.spec.ts` | kanban | UI — create an issue via the form, assert it renders on the board. |
| `telemetry.spec.ts` | telemetry | UI — dashboard renders with its summary stats. |
| `whatsapp.spec.ts` | whatsapp | Hybrid — link the account + you send a real message; verified via a workflow-run increment. |
| `telegram.spec.ts` | telegram | Hybrid — you send a real message; verified via a workflow-run increment. |

"Hybrid" tests pause and print a console instruction for a real-world action
(scan a QR, send a phone message), then poll for the effect. Neither Playwright
nor an AI agent can send those messages — a human does; the test just signals and
waits.

## Prerequisites

1. A tupiflow deployment running and reachable (default `http://localhost:3000`).
   For a local prod build, see the host repo's `dev.md` (prod mode).
2. An **admin user** (email+password) whose email matches the app's `ADMIN_EMAIL`.
3. The plugins under test **installed and enabled** in that deployment.
4. For hybrid tests: the telemetry plugin installed (used as the inbound signal),
   and the whatsapp/telegram connections created.

## Setup

```bash
pnpm install
pnpm e2e:install                 # one-time: download Chromium
cp e2e/.env.example e2e/.env     # then fill it in (gitignored)
```

`e2e/.env`:

```
E2E_BASE_URL=http://localhost:3000
E2E_ADMIN_EMAIL=you@example.com
E2E_ADMIN_PASSWORD=...
# optional
E2E_MEMORY_AGENT=               # display name of a memory-enabled /chat agent
E2E_WHATSAPP_CONNECTION=WhatsApp
E2E_TELEGRAM_CONNECTION=Telegram
E2E_HUMAN_TIMEOUT_MS=180000
```

## Running

```bash
pnpm test:e2e:preflight   # readiness report — run this FIRST
pnpm test:e2e:auto        # kanban + telemetry + memory (no human needed)
pnpm test:e2e:hybrid      # whatsapp + telegram (watch console for prompts)
pnpm test:e2e             # everything
pnpm test:e2e:report      # open the last HTML report
```

### Preflight first

`pnpm test:e2e:preflight` checks every prerequisite in one pass and reports
PASS/FAIL per item — is the app up, is the admin session valid, is each plugin
**installed + enabled + not pending a host restart**, are connections present.
Run it before any real (especially hybrid) test so you never burn a
human-in-the-loop run on a missing dependency. Each spec also re-checks its own
prerequisites in a `beforeEach`, so individual tests fail fast with a targeted
message.

## Auth

Login happens once in `auth.setup.ts` (a Playwright project dependency) and is
persisted to `.auth/admin.json` via `storageState`; every other test reuses it.
When the session expires, delete `.auth/admin.json` and re-run. Multiple users =
multiple state files.

## Layout

```
playwright.config.ts     # projects: setup -> preflight / automated / hybrid
e2e/
  auth.setup.ts          # admin login -> .auth/admin.json
  preflight.spec.ts      # readiness report
  *.spec.ts              # one per plugin
  helpers/
    env.ts               # reads e2e/.env
    preflight.ts         # prerequisite checks (installed, configured, ...)
    human-step.ts        # console prompt + poll for human-in-the-loop steps
    telemetry.ts         # read a dashboard stat (the inbound-message signal)
```

## Notes

- The plugin prod bundles ship **no `data-testid`** attributes, so selectors lean
  on placeholder/title/role/text. First runs against a new build may need a
  selector tweak; adjust in the relevant spec.
- Never commit secrets: `e2e/.env` and `.auth/` are gitignored.
