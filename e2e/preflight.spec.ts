import { test } from "@playwright/test";
import { env } from "./helpers/env.ts";
import {
  check,
  requireConnection,
  requirePluginInstalled,
  requirePluginVersion,
  requireRoute,
  requireSession,
  requireTelemetry,
  requireToolConfigured,
} from "./helpers/preflight.ts";

const PLUGINS = [
  "kanban",
  "telemetry",
  "memory",
  "whatsapp",
  "telegram",
  "workflow-builder",
];

// Minimum INSTALLED plugin versions the specs depend on (a bundle that ships a
// required fix). Black-box: these mirror plugin source versions but are asserted
// against the DEPLOYED build via GET /api/plugins, so a stale deployment is
// caught here instead of failing mysteriously mid-test. Add an entry whenever a
// spec starts relying on behaviour from a specific plugin version.
const PLUGIN_MIN_VERSIONS: Record<string, string> = {
  memory: "0.6.1", // awaits api.db.client(); older bundles fail save/search
  "workflow-builder": "1.4.1", // drops nonexistent kb_collection_ids col; <1.4.1 breaks update-agent
};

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

  // Is the INSTALLED bundle new enough for the specs that depend on it?
  for (const [name, min] of Object.entries(PLUGIN_MIN_VERSIONS)) {
    await check(`plugin version >= ${min}: ${name}`, () =>
      requirePluginVersion(page, name, min)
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

  // workflow-builder actions need no integration binding, so a registered
  // action button (no "not configured" gate) is the readiness signal.
  await check("workflow-builder tools registered", () =>
    requireToolConfigured(page, "workflow-builder/list-actions")
  );

  await check(`whatsapp connection "${env.whatsappConnection}" exists`, () =>
    requireConnection(page, env.whatsappConnection)
  );

  await check(
    `telegram connection "${env.telegramConnection}" exists + running`,
    () => requireConnection(page, env.telegramConnection, { running: true })
  );
});
