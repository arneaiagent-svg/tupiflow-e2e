import type { Page } from "@playwright/test";

export const TELEMETRY_URL = "/plugins/telemetry/telemetry";

/**
 * Read a numeric StatCard value from the telemetry dashboard by its label.
 * StatCard renders: <div.rounded-lg ...><div ...>{label}</div><div.text-2xl>{value}</div>.
 * Returns NaN if the value isn't a plain number (e.g. "1.2k") — callers that
 * need exact deltas should pick a raw-count stat like "Workflow runs".
 */
export async function readStat(page: Page, label: string): Promise<number> {
  await page.goto(TELEMETRY_URL);
  // Force a fresh fetch rather than waiting for the 60s auto-refresh.
  await page.reload();
  const card = page.locator("div.rounded-lg", { hasText: label }).first();
  const raw = (await card.locator(".text-2xl").innerText()).trim();
  return Number(raw.replace(/[^0-9.]/g, ""));
}
