import { expect, test } from "@playwright/test";
import { requirePluginInstalled } from "./helpers/preflight.ts";
import { TELEMETRY_URL } from "./helpers/telemetry.ts";

test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "telemetry");
});

// Fully automated, mostly read-only: the dashboard renders, the summary strip
// shows its stat cards, and at least one section is present.
test("telemetry: dashboard renders with summary stats", async ({ page }) => {
  await page.goto(TELEMETRY_URL);

  await expect(
    page.getByRole("heading", { name: "Telemetry", level: 1 })
  ).toBeVisible({ timeout: 30_000 });

  // Summary strip cards (StatCard labels).
  await expect(page.getByText("Workflow runs", { exact: true })).toBeVisible();
  await expect(page.getByText("LLM tokens", { exact: true })).toBeVisible();

  // No render crash: the auto-refresh subtitle is present.
  await expect(
    page.getByText(/Auto-refreshes every 60s/i)
  ).toBeVisible();
});
