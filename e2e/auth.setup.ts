import { fileURLToPath } from "node:url";
import { expect, test as setup } from "@playwright/test";
import { env } from "./helpers/env.ts";

const adminState = fileURLToPath(new URL("../.auth/admin.json", import.meta.url));

// Logs in as the existing admin user once and persists the session so every
// other project reuses it via `storageState`. Re-run this whenever the session
// expires (Playwright runs it automatically as the `setup` dependency).
setup("authenticate as admin", async ({ page }) => {
  await page.goto("/");

  // Login is a dialog (DialogTrigger "Sign In" -> email form). The sign-in
  // gate may auto-open it; if not, click the trigger.
  const emailInput = page.locator("#email");
  if (!(await emailInput.isVisible().catch(() => false))) {
    await page
      .getByRole("button", { name: /^sign in$/i })
      .first()
      .click();
  }

  await expect(emailInput).toBeVisible({ timeout: 15_000 });
  await emailInput.fill(env.adminEmail);
  await page.locator("#password").fill(env.adminPassword);

  // Submit the form (button[type=submit] inside the dialog).
  await page.locator('form button[type="submit"]').click();

  // Session is established once the auth dialog/email field is gone.
  await expect(emailInput).toBeHidden({ timeout: 20_000 });
  // Sanity: a better-auth session cookie should now exist.
  const cookies = await page.context().cookies();
  expect(cookies.length).toBeGreaterThan(0);

  await page.context().storageState({ path: adminState });
});
