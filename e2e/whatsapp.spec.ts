import { expect, test } from "@playwright/test";
import { env } from "./helpers/env.ts";
import { humanStep } from "./helpers/human-step.ts";
import {
  requireConnection,
  requirePluginInstalled,
  requireTelemetry,
} from "./helpers/preflight.ts";
import { readStat } from "./helpers/telemetry.ts";

// Fail fast BEFORE prompting you to scan a QR / send a message.
test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "whatsapp");
  await requirePluginInstalled(page, "telemetry");
  await requireConnection(page, env.whatsappConnection);
  await requireTelemetry(page);
});

// Hybrid: automated UI checks + two human-in-the-loop steps (scan QR if needed,
// then send a real WhatsApp message). The inbound message dispatches a
// workflow, which we observe as a "Workflow runs" increment on the telemetry
// dashboard. Requires the telemetry plugin to be installed.
test("whatsapp: link account and process an inbound message", async ({
  page,
}) => {
  // Human steps need a generous budget on top of the human timeout.
  test.setTimeout(env.humanTimeoutMs * 2 + 60_000);

  await page.goto("/connections");

  // Find the WhatsApp connection row and open its "QR / status" action.
  const row = page
    .locator("div", { hasText: env.whatsappConnection })
    .filter({ has: page.getByRole("button", { name: /qr|status/i }) })
    .first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button", { name: /qr|status/i }).first().click();

  // Overlay: either already linked, or showing a QR to scan.
  const linkedText = page.getByText(/WhatsApp account linked/i);
  const isLinked = await linkedText.isVisible().catch(() => false);

  if (!isLinked) {
    await expect(
      page.getByAltText("WhatsApp linking QR code")
    ).toBeVisible({ timeout: 30_000 });

    await humanStep({
      instruction:
        "Open WhatsApp -> Settings -> Linked Devices -> Link a device, and scan the QR shown in the browser.",
      until: () => linkedText.isVisible().catch(() => false),
      timeoutMs: env.humanTimeoutMs,
    });
  }

  await expect(linkedText).toBeVisible();

  // Close the overlay (Done button) before measuring the baseline.
  await page.getByRole("button", { name: /^done$/i }).click().catch(() => {});

  // Baseline workflow-runs count, then ask the human to send a message.
  const before = await readStat(page, "Workflow runs");

  await humanStep({
    instruction:
      "Send a WhatsApp message (e.g. 'e2e ping') to the linked number from another phone now.",
    until: async () => {
      const after = await readStat(page, "Workflow runs");
      return Number.isFinite(after) && Number.isFinite(before) && after > before;
    },
    timeoutMs: env.humanTimeoutMs,
  });
});
