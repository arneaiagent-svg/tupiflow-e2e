import { expect, test } from "@playwright/test";
import { requirePluginInstalled } from "./helpers/preflight.ts";

test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "memory");
});

// DETERMINISTIC memory test via the /tools page — no agent, no LLM, no chat.
//
// On /tools, actions are invoked directly through POST /api/tools/test, which
// does NOT auto-inject threadId/memoryThreadId (there is no chat thread). memory
// keys rows by whatever threadId string you pass, so we supply our own and reuse
// it for both calls. This proves the real pathway: save -> embed -> vector
// search -> retrieve, with no model nondeterminism.
//
// PREREQUISITE: a memory plugin connection (configured with an embedding
// provider) must exist. If not, the tool shows "not configured" and Run test is
// disabled — the test fails below with a clear message ("error if none").

const TOOLS_URL = "/tools";
const RESULT = "pre"; // result panel renders JSON.stringify in a <pre>

async function openTool(page: import("@playwright/test").Page, actionId: string) {
  await page.getByPlaceholder(/Search tools/i).fill("memory");
  // Sidebar buttons show the action id (e.g. "memory/save-memory") in mono text.
  await page.getByRole("button").filter({ hasText: actionId }).first().click();

  // Guard: the tool must be configured, else Run test is disabled.
  const notConfigured = page.getByText(
    /not configured|Setup a .*integration first/i
  );
  if (await notConfigured.first().isVisible().catch(() => false)) {
    throw new Error(
      `Memory tool "${actionId}" is not configured. Create a memory connection ` +
        "with an embedding provider first (/connections), then re-run."
    );
  }

  // KNOWN HOST BUG (deployed build): the /tools page sends `integrationId` as a
  // TOP-LEVEL field on POST /api/tools/test (the host OVERWRITES any
  // integrationId inside the input JSON — backend routes/tools.ts:252). That
  // field comes from the "Connection (integration)" selector, which is supposed
  // to auto-bind the only integration. But tool-registry-client.tsx resets
  // integrationId="" on tool-select AFTER IntegrationSelector's auto-select
  // effect runs (warm integrations cache => child effect fires first, parent
  // clobbers it, child never retries because `value` stayed ""). The single-
  // integration field still renders its green check unconditionally, so the UI
  // LOOKS bound while integrationId is empty -> handler returns
  // "integrationId is required." There is no UI affordance to set it manually,
  // so this spec cannot pass until the host is fixed + redeployed.
  //
  // NOTE: assumes a single memory integration. With several, add a row click.
}

async function runTest(page: import("@playwright/test").Page, input: object) {
  await page.locator("#tool-input").fill(JSON.stringify(input, null, 2));
  await page.getByRole("button", { name: /run test/i }).click();
}

test("memory (/tools): save a fact then search retrieves it", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const threadId = `e2e-${Date.now()}`;
  const token = `teal-${Date.now()}`;

  await page.goto(TOOLS_URL);

  // --- save ---
  await openTool(page, "memory/save-memory");
  await runTest(page, {
    threadId,
    content: `my secret codeword is ${token}`,
    kind: "fact",
  });
  await expect(page.locator(RESULT).first()).toContainText(
    /"success":\s*true|"id"/,
    { timeout: 30_000 }
  );

  // --- search (same threadId) ---
  await openTool(page, "memory/search-memory");
  await runTest(page, { threadId, query: "secret codeword", topK: 5 });
  await expect(page.locator(RESULT).first()).toContainText(token, {
    timeout: 30_000,
  });
});
