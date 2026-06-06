import { test } from "@playwright/test";
import { env } from "./helpers/env.ts";
import {
  check,
  requireConnection,
  requirePluginInstalled,
  requireRoute,
  requireSession,
  requireTelemetry,
  requireToolConfigured,
} from "./helpers/preflight.ts";

const PLUGINS = ["kanban", "telemetry", "memory", "whatsapp", "telegram"];

// Readiness report — run this FIRST, before any real (especially human-in-the-
// loop) e2e. It checks every prerequisite in one pass and reports PASS/FAIL per
// item, failing the run if anything required is missing.
//
//   pnpm test:e2e:preflight
//
// Uses soft assertions so you see the full picture instead of stopping at the
// first gap. Runs as its own project (not a hard dependency of the others) so a
// single missing connection doesn't silently skip unrelated specs.
test("e2e prerequisites", async ({ page }) => {
  test.setTimeout(120_000);

  await check("app reachable + admin session valid", () => requireSession(page));

  // Are the plugins even installed? Source of truth before any UI check.
  for (const name of PLUGINS) {
    await check(`plugin installed + enabled: ${name}`, () =>
      requirePluginInstalled(page, name)
    );
  }

  await check("kanban board route renders", () =>
    requireRoute(page, "/plugins/kanban/board", () =>
      page
        .getByRole("button", { name: /new issue|^\+ new$/i })
        .isVisible()
        .catch(() => false)
    )
  );

  await check("telemetry dashboard installed", () => requireTelemetry(page));

  await check("memory tools registered + configured", () =>
    requireToolConfigured(page, "memory/save-memory")
  );

  await check(`whatsapp connection "${env.whatsappConnection}" exists`, () =>
    requireConnection(page, env.whatsappConnection)
  );

  await check(
    `telegram connection "${env.telegramConnection}" exists + running`,
    () => requireConnection(page, env.telegramConnection, { running: true })
  );
});
