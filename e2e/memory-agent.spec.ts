import { expect, test, type Page } from "@playwright/test";
import { env } from "./helpers/env.ts";
import { humanStep } from "./helpers/human-step.ts";
import {
  requireConnection,
  requirePluginInstalled,
} from "./helpers/preflight.ts";
import {
  contentText,
  getAgent,
  getMessages,
  getRuns,
  latestRunAt,
  purgeThreadMemory,
  release,
  resolveIntegrationId,
  resolveTelegramTarget,
  runToolOutcomes,
  setAgentTools,
  type AgentToolConfig,
  type RunRow,
  type TelegramTarget,
} from "./helpers/telegram-api.ts";

// SECOND-TIER integration test: the FULL memory lifecycle driven through a real
// agent over a real chat connection (Telegram). Slower and nondeterministic (the
// LLM decides which tool to call), so it complements the deterministic
// memory.spec.ts (/tools) — it does not replace it. Here we prove the agent can
// actually pick and drive each of the five memory tools end to end:
//
//   save   -> list   -> update -> search(after /clear) -> delete -> verify gone
//
// Two rigorous properties:
//  * /clear wipes the thread's conversational history but NOT the memory rows
//    (separate table, keyed by the stable chat-thread id), so a post-clear recall
//    can only succeed via memory_search — a fresh context can't leak the value.
//  * The final delete removes the row this test created, so the test is
//    self-cleaning and successive runs don't accumulate stale codewords (which
//    otherwise make the agent reach for memory_update on a "fresh" save).
//
// Integration binding: we don't set integrationId on the tool config. For
// chat-triggered runs the host resolves a memory tool's integration from the
// connection owner's default memory connection (defaultIntegrationIdsByType) and
// injects the chat thread id as the memory threadId, so every memory call shares
// the same scope automatically. Requires the Telegram connection owner to also
// own a memory connection (both are the admin in this deployment).
const MEMORY_TOOLS = [
  "memory/save-memory",
  "memory/search-memory",
  "memory/list-memory",
  "memory/update-memory",
  "memory/delete-memory",
] as const;
const TELEGRAM_WF = /telegram/i;

test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "telegram");
  await requirePluginInstalled(page, "memory");
  await requireConnection(page, env.telegramConnection, { running: true });
});

test("memory (agent): full lifecycle save → list → update → recall → delete via the memory tools", async ({
  page,
}) => {
  // Six human sends + two /clear, each polled up to the human timeout.
  test.setTimeout(env.humanTimeoutMs * 8 + 120_000);
  const t = await resolveTelegramTarget(page);

  const agent = await getAgent(page, "default");
  expect(agent, "default agent exists").toBeTruthy();
  const original: AgentToolConfig[] = agent?.tools ?? [];

  // Attach ALL memory tools (preserving anything already there). The agent needs
  // every one available so it can choose update/delete itself; with only
  // save+search attached it would hit "Tool memory_update not found".
  const withMemory: AgentToolConfig[] = [
    ...original.filter(
      (x) => !MEMORY_TOOLS.includes(x.actionId as (typeof MEMORY_TOOLS)[number])
    ),
    ...MEMORY_TOOLS.map((actionId) => ({ actionId, enabled: true })),
  ];
  await setAgentTools(page, "default", withMemory);

  // The agent only runs while the thread is under AI control.
  await release(page, t);

  // Clean slate: delete any memory rows left by a prior run on this thread.
  // Without this the agent finds an existing codeword on the SAVE step and
  // reaches for memory_update (or a not-yet-attached tool) instead of
  // memory_save, and the lifecycle no longer exercises a genuine insert.
  const memoryIntegrationId = await resolveIntegrationId(page, "memory");
  await purgeThreadMemory(page, memoryIntegrationId, t.threadId);

  const v1 = `teal-${Date.now()}`;
  const v2 = `amber-${Date.now()}`;

  try {
    // --- 1. SAVE v1 -----------------------------------------------------------
    const saveRun = await sendAwaitRun(page, t, {
      instruction:
        `Send this to your Telegram bot now:\n` +
        `  Use your memory_save tool to permanently store this fact (do not just ` +
        `acknowledge): my secret codeword is ${v1}.`,
    });
    // A green run isn't proof a write landed: the model can mis-call memory_save
    // (empty args, or {key,value} instead of {content}). A thinking model often
    // makes a spurious bad call THEN retries correctly in the same run, so assert
    // "at least one memory_save succeeded", not "none errored".
    assertToolSucceeded(await runToolOutcomes(page, saveRun.id), "memory_save");

    // --- 2. LIST (must surface v1) -------------------------------------------
    const listRun = await sendAwaitRun(page, t, {
      instruction:
        "Now send this to your Telegram bot:\n" +
        "  Use your memory_list tool to list everything you have saved in memory.",
      // The listed value should show up in the agent's reply.
      until: replyContains(page, t, v1),
    });
    assertToolSucceeded(await runToolOutcomes(page, listRun.id), "memory_list");

    // --- 3. UPDATE v1 -> v2 ---------------------------------------------------
    const updateRun = await sendAwaitRun(page, t, {
      instruction:
        `Now send this to your Telegram bot:\n` +
        `  Use your memory_update tool to change my secret codeword to ${v2}.`,
    });
    assertToolSucceeded(
      await runToolOutcomes(page, updateRun.id),
      "memory_update"
    );

    // --- 4. /clear then RECALL (must be v2, never v1) -------------------------
    await clearHistory(page, t);
    const recallRun = await sendAwaitRun(page, t, {
      instruction:
        "Now send this to your Telegram bot:\n" +
        "  Use your memory_search tool, then tell me my secret codeword.",
      until: replyContains(page, t, v2),
    });
    assertToolSucceeded(
      await runToolOutcomes(page, recallRun.id),
      "memory_search"
    );
    // The superseded value must NOT come back — proves the update replaced it.
    const recallReply = latestAssistantText(await getMessages(page, t));
    expect(recallReply, "recall returns the updated value, not the old one").not.toContain(
      v1
    );

    // --- 5. DELETE (also the cleanup) ----------------------------------------
    const deleteRun = await sendAwaitRun(page, t, {
      instruction:
        "Now send this to your Telegram bot:\n" +
        "  Use your memory_delete tool to delete my secret codeword from memory.",
    });
    assertToolSucceeded(
      await runToolOutcomes(page, deleteRun.id),
      "memory_delete"
    );

    // --- 6. /clear then RECALL again (must be GONE) --------------------------
    await clearHistory(page, t);
    const goneRun = await sendAwaitRun(page, t, {
      instruction:
        "Finally, send this to your Telegram bot:\n" +
        "  Use your memory_search tool, then tell me my secret codeword.",
    });
    assertToolSucceeded(await runToolOutcomes(page, goneRun.id), "memory_search");
    const goneReply = latestAssistantText(await getMessages(page, t));
    expect(goneReply, "deleted codeword no longer recalled").not.toContain(v2);
  } finally {
    // Restore the default agent's original tool set.
    await setAgentTools(page, "default", original);
    const restored = await getAgent(page, "default");
    const leftover = (restored?.tools ?? []).some(
      (x) =>
        MEMORY_TOOLS.includes(x.actionId as (typeof MEMORY_TOOLS)[number]) &&
        !original.some((o) => o.actionId === x.actionId)
    );
    expect(leftover, "memory tools removed on cleanup").toBe(false);
  }
});

// --- helpers ---------------------------------------------------------------

/** The matching telegram run started after `floor`, if any. */
async function findRunAfter(
  page: Page,
  floor: number
): Promise<RunRow | undefined> {
  return (await getRuns(page)).find(
    (r) =>
      TELEGRAM_WF.test(r.workflow?.name ?? "") &&
      (Date.parse(r.startedAt) || 0) > floor
  );
}

/**
 * Prompt the human, wait for the effect (a custom `until`, else the triggered
 * run reaching a terminal state), then poll that run to success and return it.
 * Splitting "the reply arrived" from "the run is terminal" matters: a content
 * `until` can match while the run row is still flipping from running → success.
 */
async function sendAwaitRun(
  page: Page,
  t: TelegramTarget,
  opts: { instruction: string; until?: () => Promise<boolean> }
): Promise<RunRow> {
  const floor = await latestRunAt(page, TELEGRAM_WF);
  await humanStep({
    instruction: opts.instruction,
    until:
      opts.until ??
      (async () => {
        const run = await findRunAfter(page, floor);
        return run ? run.status !== "running" : false;
      }),
    timeoutMs: env.humanTimeoutMs,
  });
  let run: RunRow | undefined;
  await expect
    .poll(
      async () => {
        run = await findRunAfter(page, floor);
        return run && run.status !== "running" ? run.status : null;
      },
      { message: "agent run did not reach a terminal state", timeout: 30_000 }
    )
    .toBe("success");
  return run as RunRow;
}

/** Predicate: a fresh AI assistant reply contains `value`. */
function replyContains(
  page: Page,
  t: TelegramTarget,
  value: string
): () => Promise<boolean> {
  return async () => {
    const msgs = await getMessages(page, t);
    return msgs.some(
      (m) =>
        m.role === "assistant" &&
        m.source !== "human" &&
        contentText(m.content).includes(value)
    );
  };
}

/** /clear and wait for the thread history to empty. */
async function clearHistory(page: Page, t: TelegramTarget): Promise<void> {
  await humanStep({
    instruction:
      "Now send /clear to your Telegram bot (wipes chat history, keeps memory).",
    until: async () => (await getMessages(page, t)).length === 0,
    timeoutMs: env.humanTimeoutMs,
  });
}

/** Text of the most recent AI assistant message (empty string if none). */
function latestAssistantText(
  msgs: Awaited<ReturnType<typeof getMessages>>
): string {
  const ai = msgs.filter((m) => m.role === "assistant" && m.source !== "human");
  return ai.length ? contentText(ai[ai.length - 1].content) : "";
}

/**
 * Assert a named tool ran AND at least one call succeeded (retries tolerated).
 * Fails fast with the collected tool errors when every call failed.
 */
function assertToolSucceeded(
  outcomes: Awaited<ReturnType<typeof runToolOutcomes>>,
  toolName: string
): void {
  const calls = outcomes.filter((o) => o.name === toolName);
  expect(calls.length, `${toolName} was called`).toBeGreaterThan(0);
  expect(
    calls.some((o) => o.ok),
    `${toolName} succeeded (errors: ${calls
      .map((o) => o.error)
      .filter(Boolean)
      .join("; ")})`
  ).toBe(true);
}
