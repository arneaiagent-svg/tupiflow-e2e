import { expect, test } from "@playwright/test";
import { env } from "./helpers/env.ts";
import { humanStep } from "./helpers/human-step.ts";
import {
  requireConnection,
  requirePluginInstalled,
  requireTelemetry,
} from "./helpers/preflight.ts";
import { readStat } from "./helpers/telemetry.ts";

// Fail fast BEFORE prompting you to send a message.
test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "telegram");
  await requirePluginInstalled(page, "telemetry");
  await requireConnection(page, env.telegramConnection, { running: true });
  await requireTelemetry(page);
});

// Hybrid: Telegram has no frontend overlay. We confirm the connection is
// configured/running on /connections, then ask the human to send a real
// Telegram message and observe the resulting workflow dispatch via the
// telemetry "Workflow runs" stat. Requires the telemetry plugin installed.
test("telegram: process an inbound message", async ({ page }) => {
  test.setTimeout(env.humanTimeoutMs + 60_000);

  await page.goto("/connections");

  // Confirm a Telegram connection exists and is running.
  const row = page
    .locator("div", { hasText: env.telegramConnection })
    .first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row.getByText(/running/i)).toBeVisible();

  const before = await readStat(page, "Workflow runs");

  await humanStep({
    instruction:
      "Send a message (e.g. 'e2e ping') to your Telegram bot now.",
    until: async () => {
      const after = await readStat(page, "Workflow runs");
      return Number.isFinite(after) && Number.isFinite(before) && after > before;
    },
    timeoutMs: env.humanTimeoutMs,
  });
});
