import { expect, test } from "@playwright/test";
import {
  requirePluginInstalled,
  requirePluginVersion,
} from "./helpers/preflight.ts";

// DETERMINISTIC workflow-builder tests via the host's direct action-invocation
// endpoint — no agent, no LLM, no chat. This is the same POST /api/tools/test
// path the /tools page fires when you click "Run test", so it stays black-box
// (drives the installed prod build over HTTP, imports no plugin source) while
// being free of the result-panel DOM race.
//
// Unlike the memory plugin, workflow-builder actions need NO integration
// binding: the host runs them with `{ actionId, input }` alone (there is no
// workflow-builder integration row, formFields is empty). So we post directly
// rather than driving the connection selector.
//
// The plugin exposes 20 actions (packages/workflow-builder/src/index.ts). We
// cover ALL of them, choosing the assertion shape per action:
//   * deterministic, no side effect  -> assert the real result payload
//   * mutating / external / LLM / fires a real notification or takeover
//     -> assert the validation/error path only, so the test never spams a live
//        channel, hijacks a connection, burns LLM tokens, or depends on a
//        flaky upstream. Where a deterministic non-destructive happy path
//        exists (e.g. fetch-models against a wrong-type integration), we use it.
//
// One UI smoke test at the bottom proves the /tools page actually renders and
// runs a workflow-builder action end-to-end.

const PLUGIN = "workflow-builder";

type StepResult = {
  success: boolean;
  data?: Record<string, unknown> & {
    count?: number;
    warning?: string;
    actions?: Array<{ actionId: string }>;
    tools?: unknown[];
    integrations?: Array<{ integrationId: string; type: string }>;
    connections?: Array<{ integrationType: string }>;
    agents?: Array<{ slug: string }>;
    workflows?: Array<{ id: string; name: string }>;
    hash?: string;
    algorithm?: string;
    inputLength?: number;
    value?: unknown;
    id?: string;
    nodes?: unknown[];
    executions?: unknown[];
    slug?: string;
    deleted?: boolean;
    status?: number;
  };
  error?: { message: string };
};

/**
 * Invoke a workflow-builder action through the same endpoint the /tools page
 * uses, and return the unwrapped StepResult. The host wraps a reached-handler
 * result as { result, durationMs }; a host-level rejection (e.g. unknown
 * actionId) comes back as { error }.
 */
async function invoke(
  page: import("@playwright/test").Page,
  action: string,
  input: object
): Promise<StepResult> {
  const res = await page.request.post("/api/tools/test", {
    data: { actionId: `${PLUGIN}/${action}`, input },
  });
  const body = (await res.json()) as {
    result?: StepResult;
    error?: string;
  };
  if (!body.result) {
    throw new Error(
      `tools/test returned no result for ${PLUGIN}/${action} ` +
        `(host error: ${body.error ?? "unknown"}).`
    );
  }
  return body.result;
}

test.beforeEach(async ({ page }) => {
  // Source of truth: the plugin must be installed + enabled on the deployment.
  // (Not gated to a min version here — most actions work on any build; only the
  // agent-update lifecycle below needs the >=1.4.1 kb-column fix, so it gates
  // itself inline rather than blocking the other 19 actions.)
  await requirePluginInstalled(page, PLUGIN);
});

// ---------------------------------------------------------------------------
// Discovery actions — deterministic, read-only.
// ---------------------------------------------------------------------------

test("list-actions: returns the built-in system actions", async ({ page }) => {
  const r = await invoke(page, "list-actions", {});
  expect(r.success).toBe(true);
  expect(r.data?.count).toBe(4);
  const ids = (r.data?.actions ?? []).map((a) => a.actionId);
  expect(ids).toEqual(
    expect.arrayContaining(["HTTP Request", "Database Query", "AI Agent"])
  );
  // Honest about the sandbox limitation: plugin actions aren't enumerable here.
  expect(r.data?.warning).toMatch(/registry plugin sandbox/i);
});

test("list-tools: sandbox cannot enumerate, returns empty page + warning", async ({
  page,
}) => {
  const r = await invoke(page, "list-tools", {});
  expect(r.success).toBe(true);
  expect(r.data?.tools).toEqual([]);
  expect(r.data?.count).toBe(0);
  expect(r.data?.warning).toMatch(/not enumerable/i);
});

test("list-integrations: returns the tenant's configured integrations", async ({
  page,
}) => {
  const r = await invoke(page, "list-integrations", {});
  expect(r.success).toBe(true);
  expect(r.data?.count).toBeGreaterThan(0);
  for (const row of r.data?.integrations ?? []) {
    expect(row.integrationId).toBeTruthy();
    expect(row.type).toBeTruthy();
  }
});

test("list-integrations: type filter narrows the result", async ({ page }) => {
  // memory is a known-present integration type on this deployment.
  const r = await invoke(page, "list-integrations", { type: "memory" });
  expect(r.success).toBe(true);
  for (const row of r.data?.integrations ?? []) {
    expect(row.type).toBe("memory");
  }
});

test("list-connections: returns chat-style connections only", async ({
  page,
}) => {
  const r = await invoke(page, "list-connections", {});
  expect(r.success).toBe(true);
  // Each returned row must be an actual connection type (telegram/whatsapp/…),
  // never an AI-provider integration.
  for (const c of r.data?.connections ?? []) {
    expect(c.integrationType).not.toMatch(/^agents_/);
  }
});

test("list-agents: includes the protected default agent", async ({ page }) => {
  const r = await invoke(page, "list-agents", {});
  expect(r.success).toBe(true);
  const slugs = (r.data?.agents ?? []).map((a) => a.slug);
  expect(slugs).toContain("default");
});

test("list-workflows: returns the owned workflow list", async ({ page }) => {
  const r = await invoke(page, "list-workflows", {});
  expect(r.success).toBe(true);
  expect(Array.isArray(r.data?.workflows)).toBe(true);
  expect(r.data?.count).toBe(r.data?.workflows?.length);
});

// ---------------------------------------------------------------------------
// Compute / sandbox utilities — fully deterministic.
// ---------------------------------------------------------------------------

test("compute-hash: SHA-256 of a known string", async ({ page }) => {
  const r = await invoke(page, "compute-hash", { input: "abc" });
  expect(r.success).toBe(true);
  // Canonical SHA-256("abc").
  expect(r.data?.hash).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
  expect(r.data?.algorithm).toBe("sha256");
  expect(r.data?.inputLength).toBe(3);
});

test("run-js: evaluates a snippet against injected data", async ({ page }) => {
  const r = await invoke(page, "run-js", {
    code: "return data.a + data.b;",
    data: { a: 2, b: 3 },
  });
  // KNOWN HOST BUG on stale builds: the QuickJS sandbox wasm asset is missing
  // from .output/server/_libs/@jitl/emscripten-module.wasm (nitro's minified
  // rollup bundle rewrote the load path but never copied the .wasm). Surface it
  // as an actionable host-rebuild message instead of a cryptic ENOENT.
  if (
    !r.success &&
    /emscripten-module\.wasm|_libs\/@jitl/.test(r.error?.message ?? "")
  ) {
    throw new Error(
      "HOST BUILD BUG: run-js sandbox wasm missing from the deployed build " +
        "(.output/server/_libs/@jitl/emscripten-module.wasm). Externalize " +
        "quickjs-emscripten in nitro.config.ts `externals.external`, rebuild " +
        "the host, and redeploy. Raw error: " +
        (r.error?.message ?? "")
    );
  }
  expect(r.success).toBe(true);
  expect(r.data?.value).toBe(5);
});

// ---------------------------------------------------------------------------
// Workflow read/exec — happy path off a real owned workflow, plus the
// required-arg guard. execute-workflow is asserted only on its guard so the
// test never kicks off a real durable run.
// ---------------------------------------------------------------------------

test("get-workflow: requires workflowId, then returns the full graph", async ({
  page,
}) => {
  // guard
  const missing = await invoke(page, "get-workflow", {});
  expect(missing.success).toBe(false);
  expect(missing.error?.message).toMatch(/workflowId is required/i);

  // happy path — derive a real owned id from list-workflows
  const list = await invoke(page, "list-workflows", {});
  const first = list.data?.workflows?.[0];
  test.skip(!first, "No workflows exist on this deployment to fetch.");
  const got = await invoke(page, "get-workflow", { workflowId: first?.id });
  expect(got.success).toBe(true);
  expect(got.data?.id).toBe(first?.id);
  expect(Array.isArray(got.data?.nodes)).toBe(true);
});

test("get-workflow-executions: requires workflowId, then lists executions", async ({
  page,
}) => {
  const missing = await invoke(page, "get-workflow-executions", {});
  expect(missing.success).toBe(false);
  expect(missing.error?.message).toMatch(/workflowId is required/i);

  const list = await invoke(page, "list-workflows", {});
  const first = list.data?.workflows?.[0];
  test.skip(!first, "No workflows exist on this deployment to query.");
  const got = await invoke(page, "get-workflow-executions", {
    workflowId: first?.id,
    limit: 3,
  });
  expect(got.success).toBe(true);
  expect(Array.isArray(got.data?.executions)).toBe(true);
});

test("execute-workflow: guards missing workflowId (no real run fired)", async ({
  page,
}) => {
  const r = await invoke(page, "execute-workflow", {});
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/workflowId is required/i);
});

// ---------------------------------------------------------------------------
// create-workflow is LLM-backed (generates a graph via api.llm.call). We only
// assert the cheap required-arg guard so the test stays deterministic and
// spends no tokens.
// ---------------------------------------------------------------------------

test("create-workflow: guards missing description (no LLM call)", async ({
  page,
}) => {
  const r = await invoke(page, "create-workflow", {});
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/workflowDescription is required/i);
});

// ---------------------------------------------------------------------------
// Agent CRUD — full create -> update -> delete lifecycle. update-agent needs
// the >=1.4.1 fix (older builds SELECT a nonexistent kb_collection_ids column
// and fail every call), so this single test gates itself on the deployed
// version rather than blocking the rest of the suite.
// ---------------------------------------------------------------------------

test("agent lifecycle: create -> list -> update -> delete", async ({ page }) => {
  await requirePluginVersion(page, PLUGIN, "1.4.1");

  const slug = `e2e-wb-${Date.now()}`;

  // create
  const created = await invoke(page, "create-agent", {
    slug,
    name: "E2E WB Agent",
    description: "created by e2e",
    body: "You are an e2e probe agent.",
  });
  expect(created.success).toBe(true);
  expect(created.data?.slug).toBe(slug);

  try {
    // list shows it
    const listed = await invoke(page, "list-agents", {});
    expect((listed.data?.agents ?? []).map((a) => a.slug)).toContain(slug);

    // update a scalar field (this is the call that 1.4.0 broke)
    const updated = await invoke(page, "update-agent", {
      slug,
      description: "updated by e2e",
    });
    expect(updated.success).toBe(true);
    expect(updated.data?.slug).toBe(slug);
  } finally {
    // delete — always clean up, even if an assertion above failed
    const deleted = await invoke(page, "delete-agent", { slug });
    expect(deleted.success).toBe(true);
    expect(deleted.data?.deleted).toBe(true);
  }

  // gone from the list
  const after = await invoke(page, "list-agents", {});
  expect((after.data?.agents ?? []).map((a) => a.slug)).not.toContain(slug);
});

test("create-agent: rejects an invalid slug", async ({ page }) => {
  const r = await invoke(page, "create-agent", { slug: "Bad Slug", name: "x" });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/invalid slug/i);
});

test("delete-agent: refuses to delete the protected 'default' agent", async ({
  page,
}) => {
  const r = await invoke(page, "delete-agent", { slug: "default" });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/protected and cannot be deleted/i);
});

test("update-agent: reports not-found for an unknown slug", async ({ page }) => {
  await requirePluginVersion(page, PLUGIN, "1.4.1");
  const r = await invoke(page, "update-agent", {
    slug: `nope-${Date.now()}`,
    description: "x",
  });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/not found/i);
});

// ---------------------------------------------------------------------------
// launch-agent is a real subagent (LLM) call — assert only the prompt guard.
// ---------------------------------------------------------------------------

test("launch-agent: guards an empty prompt (no LLM call)", async ({ page }) => {
  const r = await invoke(page, "launch-agent", { agentSlug: "default" });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/prompt is required/i);
});

test("launch-agent: resolves the default agent and enters the run loop (regression)", async ({
  page,
}) => {
  // Regression guard for the host bug where launchAgent resolved agents
  // cache-only and reported every slug — including "default" — as "not found"
  // (fixed by routing through the DB-backed getAgent + warming the cache at
  // boot). The assertion is that it RESOLVES the agent: it must never fail with
  // "not found".
  //
  // It cannot fully execute here: the agent loop calls getWritable(), which
  // requires a real workflow/step runtime that the /tools direct-invoke
  // endpoint doesn't provide. Reaching that boundary still proves resolution +
  // prep ran. So accept success (if run inside a workflow) OR the
  // workflow-context error — but never not-found.
  test.setTimeout(60_000);
  const r = await invoke(page, "launch-agent", {
    agentSlug: "default",
    prompt: "Reply with exactly: OK",
  });
  const msg = r.error?.message ?? "";
  expect(msg).not.toMatch(/not found/i);
  expect(r.success || /getWritable|workflow or step/i.test(msg)).toBe(true);
});

// ---------------------------------------------------------------------------
// HTTP fetch tools.
// ---------------------------------------------------------------------------

test("fetch: requires a url, then performs a real GET", async ({ page }) => {
  const missing = await invoke(page, "fetch", {});
  expect(missing.success).toBe(false);
  expect(missing.error?.message).toMatch(/url is required/i);

  // example.com is the canonical stable, low-flake fetch target.
  const got = await invoke(page, "fetch", {
    url: "https://example.com",
    responseType: "text",
  });
  expect(got.success).toBe(true);
  expect(got.data?.status).toBe(200);
});

test("fetch-article: requires a url", async ({ page }) => {
  // Happy path crawls + parses a live page (worker + jsdom) — too flaky for a
  // deterministic suite. The required-arg guard proves the action is wired.
  const r = await invoke(page, "fetch-article", {});
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/url is required/i);
});

// ---------------------------------------------------------------------------
// fetch-models — deterministic non-destructive paths: missing id, and a
// wrong-type integration (memory) which the action rejects before any network.
// ---------------------------------------------------------------------------

test("fetch-models: guards missing id and rejects a non-AI-provider integration", async ({
  page,
}) => {
  const missing = await invoke(page, "fetch-models", {});
  expect(missing.success).toBe(false);
  expect(missing.error?.message).toMatch(/modelIntegrationId is required/i);

  // Find a non-`agents_*` integration to prove the type guard fires before any
  // provider API call. Skip if the tenant somehow has only AI providers.
  const ints = await invoke(page, "list-integrations", {});
  const nonProvider = (ints.data?.integrations ?? []).find(
    (i) => !i.type.startsWith("agents_")
  );
  test.skip(!nonProvider, "No non-AI-provider integration to assert against.");
  const r = await invoke(page, "fetch-models", {
    modelIntegrationId: nonProvider?.integrationId,
  });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/not an AI provider/i);
});

// ---------------------------------------------------------------------------
// send-error-notification fires real channels (webhook/ntfy/telegram/whatsapp)
// and request-human-takeover hijacks a live thread — assert ONLY their guards
// so the suite never spams operators or seizes a connection.
// ---------------------------------------------------------------------------

test("send-error-notification: guards missing message (no channel fired)", async ({
  page,
}) => {
  const r = await invoke(page, "send-error-notification", {});
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/message is required/i);
});

test("request-human-takeover: guards missing integrationId (no takeover engaged)", async ({
  page,
}) => {
  const r = await invoke(page, "request-human-takeover", {});
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/integrationId/i);
});

// ---------------------------------------------------------------------------
// EDGE / NEGATIVE CASES — beyond required-arg guards. These exercise the real
// failure + boundary behaviour of the deterministic tools.
// ---------------------------------------------------------------------------

test("run-js edge: infinite loop is interrupted by the timeout", async ({
  page,
}) => {
  const r = await invoke(page, "run-js", {
    code: "while (true) {}",
    timeoutMs: 500,
  });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/interrupt/i);
});

test("run-js edge: a syntax error is reported, not thrown", async ({ page }) => {
  const r = await invoke(page, "run-js", { code: "return (1 +" });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/unexpected|token|syntax/i);
});

test("run-js edge: dangerous globals are absent in the sandbox", async ({
  page,
}) => {
  const r = await invoke(page, "run-js", {
    code: 'return typeof fetch + "," + typeof process + "," + typeof require',
  });
  expect(r.success).toBe(true);
  expect(r.data?.value).toBe("undefined,undefined,undefined");
});

test("run-js edge: console.log is captured into logs", async ({ page }) => {
  const r = await invoke(page, "run-js", {
    code: 'console.log("hi", 42); return 1;',
  });
  expect(r.success).toBe(true);
  expect((r.data as { logs?: string[] })?.logs).toEqual(["hi 42"]);
});

test("run-js edge: a non-serializable return is rejected", async ({ page }) => {
  const r = await invoke(page, "run-js", { code: "return 10n;" }); // BigInt
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/stringify|serial/i);
});

test("run-js edge: a missing return is reported", async ({ page }) => {
  const r = await invoke(page, "run-js", { code: "const x = 1;" });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/returned undefined|return/i);
});

test("compute-hash edge: empty string and multibyte input", async ({ page }) => {
  const empty = await invoke(page, "compute-hash", { input: "" });
  expect(empty.success).toBe(true);
  // Canonical SHA-256("").
  expect(empty.data?.hash).toBe(
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
  );
  expect(empty.data?.inputLength).toBe(0);

  // inputLength counts UTF-16 code units (string length), not UTF-8 bytes.
  const multi = await invoke(page, "compute-hash", { input: "héllo" });
  expect(multi.success).toBe(true);
  expect(multi.data?.inputLength).toBe(5);
});

test("get-workflow edge: unknown id returns not-found, not a crash", async ({
  page,
}) => {
  const r = await invoke(page, "get-workflow", { workflowId: "nope-xyz-123" });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/not found|not owned/i);
});

test("delete-agent edge: unknown slug returns not-found", async ({ page }) => {
  const r = await invoke(page, "delete-agent", {
    slug: `ghost-${Date.now()}`,
  });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/not found/i);
});

test("create-agent edge: duplicate slug is rejected", async ({ page }) => {
  // "default" always exists.
  const r = await invoke(page, "create-agent", { slug: "default", name: "x" });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/already exists/i);
});

test("list-integrations edge: a no-match type filter returns an empty set", async ({
  page,
}) => {
  const r = await invoke(page, "list-integrations", { type: "zzz-nomatch" });
  expect(r.success).toBe(true);
  expect(r.data?.count).toBe(0);
  expect(r.data?.integrations).toEqual([]);
});

test("fetch edge: a 404 surfaces as success:false-status, not a thrown error", async ({
  page,
}) => {
  const r = await invoke(page, "fetch", {
    url: "https://example.com/this-path-404",
    responseType: "text",
  });
  // The tool resolves the request; the HTTP status is reported in data.
  expect(r.success).toBe(true);
  expect(r.data?.status).toBe(404);
});

test("fetch edge: an unresolvable host fails cleanly", async ({ page }) => {
  const r = await invoke(page, "fetch", {
    url: "https://nonexistent.invalid-tld-xyz",
  });
  expect(r.success).toBe(false);
  expect(r.error?.message).toMatch(/fetch failed|enotfound|dns|getaddrinfo/i);
});

// ---------------------------------------------------------------------------
// UI smoke — prove the /tools page renders a workflow-builder action and runs
// it through the actual button, not just the API. Uses a deterministic,
// side-effect-free action (list-actions).
// ---------------------------------------------------------------------------

test("UI: /tools renders + runs a workflow-builder action", async ({ page }) => {
  await page.goto("/tools");
  await page.getByPlaceholder(/Search tools/i).fill("workflow-builder");
  const actionButton = page
    .getByRole("button")
    .filter({ hasText: "workflow-builder/list-actions" })
    .first();
  await expect(actionButton).toBeVisible();
  await actionButton.click();

  await page.locator("#tool-input").fill("{}");
  const respPromise = page.waitForResponse(
    (r) =>
      r.url().includes("/api/tools/test") && r.request().method() === "POST"
  );
  await page.getByRole("button", { name: /run test/i }).click();
  const body = (await (await respPromise).json()) as { result?: StepResult };
  expect(body.result?.success).toBe(true);
  // Result panel renders the success payload.
  await expect(page.locator("pre").first()).toContainText(/"success":\s*true/);
});
