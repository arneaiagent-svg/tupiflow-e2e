import { expect, test } from "@playwright/test";
import {
  requirePluginInstalled,
  requirePluginVersion,
} from "./helpers/preflight.ts";

test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "memory");
  // The deployed bundle must be new enough to actually work (await api.db.client).
  await requirePluginVersion(page, "memory", "0.6.1");
});

// DETERMINISTIC memory tests via the /tools page — no agent, no LLM, no chat.
//
// On /tools, actions are invoked directly through POST /api/tools/test, which
// does NOT auto-inject threadId/memoryThreadId (there is no chat thread). memory
// keys rows by whatever threadId string we pass, so each test supplies its own
// unique threadId and reuses it across calls. This proves the real pathways
// (save -> embed -> vector search -> retrieve, version/supersede, delete) with
// no model nondeterminism.
//
// The memory plugin exposes five actions (see packages/memory/src/index.ts):
//   memory/save-memory    {integrationId, threadId, content, kind?}  -> {id, semantic}
//   memory/search-memory  {integrationId, threadId, query, topK?}    -> {results[], count}
//   memory/list-memory    {integrationId, threadId, kind?, limit?}   -> {results[], count}
//   memory/update-memory  {integrationId, memoryId, content}         -> {id}  (versioned)
//   memory/delete-memory  {integrationId, memoryId}                  -> {id}
// list/search only return ACTIVE rows (validTo IS NULL), so an update's
// superseded row and a deleted row both drop out — which is what we assert.
//
// PREREQUISITE: a memory connection (configured with an embedding provider) must
// exist. If not, the tool shows "not configured" and Run test is disabled — the
// test fails below with a clear message.

const TOOLS_URL = "/tools";
const RESULT = "pre"; // result panel renders JSON.stringify(result) in a <pre>

type StepResult = {
  success: boolean;
  data?: Record<string, unknown> & {
    id?: string;
    semantic?: boolean;
    results?: Array<{ id: string; content: string; kind?: string }>;
    count?: number;
  };
  error?: { message: string };
};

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

  // Integration binding: /tools sends `integrationId` as a TOP-LEVEL field on
  // POST /api/tools/test (the host ignores any integrationId inside the input
  // JSON). It comes from the "Connection (integration)" selector, which
  // auto-binds the single memory integration once the integrations query
  // resolves. All five memory actions share the same integration type, so the
  // binding persists across openTool() calls within a test — no re-selection
  // needed. (A host bug that cleared this on tool-switch was fixed in
  // tool-registry-client.tsx; pre-fix builds returned "integrationId is
  // required" here.)
  // NOTE: assumes a single memory integration. With several, add a row click.
}

/**
 * Run the currently-open tool with `input` and return the StepResult straight
 * off the POST /api/tools/test response — deterministic, no result-panel race.
 * The host route wraps the handler result as { result, durationMs }.
 */
async function runStep(
  page: import("@playwright/test").Page,
  input: object
): Promise<StepResult> {
  await page.locator("#tool-input").fill(JSON.stringify(input, null, 2));
  const respPromise = page.waitForResponse(
    (r) =>
      r.url().includes("/api/tools/test") && r.request().method() === "POST"
  );
  await page.getByRole("button", { name: /run test/i }).click();
  const body = (await (await respPromise).json()) as {
    result?: StepResult;
    error?: string;
  };
  if (!body.result) {
    throw new Error(
      `tools/test returned no result (host error: ${body.error ?? "unknown"}).`
    );
  }
  return body.result;
}

test("memory (/tools): save a fact then search retrieves it", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const threadId = `e2e-save-${Date.now()}`;
  const token = `teal-${Date.now()}`;

  await page.goto(TOOLS_URL);

  // --- save ---
  await openTool(page, "memory/save-memory");
  const saved = await runStep(page, {
    threadId,
    content: `my secret codeword is ${token}`,
    kind: "fact",
  });
  expect(saved.success).toBe(true);
  expect(saved.data?.id).toBeTruthy();
  // UI coverage: the result panel renders the success payload too.
  await expect(page.locator(RESULT).first()).toContainText(/"success":\s*true/);

  // --- search (same threadId) ---
  await openTool(page, "memory/search-memory");
  const searched = await runStep(page, {
    threadId,
    query: "secret codeword",
    topK: 5,
  });
  expect(searched.success).toBe(true);
  expect(JSON.stringify(searched.data?.results)).toContain(token);
});

test("memory (/tools): full lifecycle save -> list -> update -> search -> delete", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const threadId = `e2e-life-${Date.now()}`;
  const v1 = `alpha-${Date.now()}`;

  await page.goto(TOOLS_URL);

  // --- save a fact ---
  await openTool(page, "memory/save-memory");
  const saved = await runStep(page, {
    threadId,
    content: `the launch city is ${v1}`,
    kind: "fact",
  });
  expect(saved.success).toBe(true);
  const id1 = saved.data?.id;
  expect(id1).toBeTruthy();

  // --- list: the fact is present and active ---
  await openTool(page, "memory/list-memory");
  const listed1 = await runStep(page, { threadId });
  expect(listed1.success).toBe(true);
  expect(listed1.data?.results?.some((r) => r.id === id1)).toBe(true);
  expect(JSON.stringify(listed1.data?.results)).toContain(v1);

  // --- update: supersede the row with new content (new versioned id) ---
  const v2 = `beta-${Date.now()}`;
  await openTool(page, "memory/update-memory");
  const updated = await runStep(page, {
    memoryId: id1,
    content: `the launch city is ${v2}`,
  });
  expect(updated.success).toBe(true);
  const id2 = updated.data?.id;
  expect(id2).toBeTruthy();
  expect(id2).not.toBe(id1); // versioned: a NEW row, old one superseded

  // --- list again: new value present, old value + old id gone (superseded) ---
  await openTool(page, "memory/list-memory");
  const listed2 = await runStep(page, { threadId });
  expect(listed2.success).toBe(true);
  const contents2 = JSON.stringify(listed2.data?.results);
  expect(contents2).toContain(v2);
  expect(contents2).not.toContain(v1);
  expect(listed2.data?.results?.some((r) => r.id === id1)).toBe(false);

  // --- search finds the updated content via semantic recall ---
  await openTool(page, "memory/search-memory");
  const searched = await runStep(page, {
    threadId,
    query: "launch city",
    topK: 5,
  });
  expect(searched.success).toBe(true);
  expect(JSON.stringify(searched.data?.results)).toContain(v2);

  // --- delete the active row ---
  await openTool(page, "memory/delete-memory");
  const deleted = await runStep(page, { memoryId: id2 });
  expect(deleted.success).toBe(true);
  expect(deleted.data?.id).toBe(id2);

  // --- list once more: thread has no active rows for this content ---
  await openTool(page, "memory/list-memory");
  const listed3 = await runStep(page, { threadId });
  expect(listed3.success).toBe(true);
  expect(JSON.stringify(listed3.data?.results)).not.toContain(v2);
});
