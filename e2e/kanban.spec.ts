import { expect, test } from "@playwright/test";
import { requirePluginInstalled } from "./helpers/preflight.ts";

test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "kanban");
});

// Fully automated: open the board, create an issue via the form, assert it
// renders. The kanban bundle ships no data-testid attributes, so selectors lean
// on placeholder/title/text. Adjust here if the prod bundle differs.
const BOARD_URL = "/plugins/kanban/board";

test("kanban: create an issue and see it on the board", async ({ page }) => {
  await page.goto(BOARD_URL);

  // Board chrome is present (toolbar "+ New" button, title="New issue (C)").
  const newIssueButton = page.getByRole("button", { name: /new issue|^\+ new$/i });
  await expect(newIssueButton).toBeVisible({ timeout: 30_000 });
  await newIssueButton.click();

  // Create-issue dialog.
  const title = `E2E issue ${Date.now()}`;
  await page.getByPlaceholder("Issue title").fill(title);
  await page.getByPlaceholder("Add description...").fill("Created by Playwright e2e.");
  await page.getByRole("button", { name: /^create$/i }).click();

  // The new card shows up on the board.
  await expect(page.getByText(title, { exact: false })).toBeVisible({
    timeout: 15_000,
  });
});
