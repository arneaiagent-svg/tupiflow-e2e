import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

// Load e2e/.env (gitignored) for E2E_BASE_URL / E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD.
// Falls back to process env if the file is absent.
const envFile = fileURLToPath(new URL("./e2e/.env", import.meta.url));
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

// Session captured by auth.setup.ts and reused by every test project.
const adminState = fileURLToPath(new URL("./.auth/admin.json", import.meta.url));

export default defineConfig({
  testDir: "./e2e",
  // Human-in-the-loop specs must run one at a time and never retry.
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: [["list"], ["html", { open: "never" }]],
  timeout: 60_000,
  // We test the already-running prod stack (docker compose ... up). No webServer:
  // Playwright attaches to localhost:3000, it does not start anything.
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    navigationTimeout: 60_000,
  },
  projects: [
    {
      name: "setup",
      testMatch: /auth\.setup\.ts/,
    },
    {
      // Readiness report — run on demand: `pnpm test:e2e:preflight`. Not a hard
      // dependency of the others (a single missing connection shouldn't skip
      // unrelated specs); per-spec guards enforce prerequisites at test time.
      name: "preflight",
      testMatch: /preflight\.spec\.ts/,
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"], storageState: adminState },
    },
    {
      // Fully automated UI/tool tests.
      name: "automated",
      testMatch:
        /(kanban|telemetry|memory|workflow-builder)\.spec\.ts|(telegram|whatsapp)-(takeover|outbound-media)\.spec\.ts/,
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"], storageState: adminState },
    },
    {
      // Hybrid: pauses for a real phone message, polls for the effect.
      // Headed so you can watch, and so the console prompts are obvious.
      name: "hybrid",
      testMatch:
        /(whatsapp|telegram)\.spec\.ts|(telegram|whatsapp)-(inbound-media|keywords|takeover-notify|approval)\.spec\.ts|memory-agent\.spec\.ts/,
      dependencies: ["setup"],
      use: {
        ...devices["Desktop Chrome"],
        storageState: adminState,
        headless: false,
      },
    },
  ],
});
