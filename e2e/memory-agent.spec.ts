import { expect, test } from "@playwright/test";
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
  release,
  resolveTelegramTarget,
  runToolOutcomes,
  setAgentTools,
  type AgentToolConfig,
  type RunRow,
} from "./helpers/telegram-api.ts";

// SECOND-TIER integration test: memory through a real agent over a real chat
// connection (Telegram). Slower and nondeterministic (the LLM decides whether to
// call the tools), so it complements the deterministic memory.spec.ts (/tools) —
// it does not replace it.
//
// Why Telegram (not /chat): the prior /chat version needed a pre-built
// memory-enabled agent named via E2E_MEMORY_AGENT and was skipped otherwise.
// The Telegram connection always runs the agent slug "default", so we attach the
// memory tools to it ourselves (and restore in finally), exactly like the
// required-tool-approval spec does — no special agent, nothing skipped.
//
// The rigorous part: between save and recall we send /clear, which wipes the
// thread's conversational history but NOT the memory rows (those live in the
// memory plugin's own table, keyed by the stable chat-thread id). So the only
// way the agent can answer the recall is to actually call memory_search — a
// fresh context can't leak the codeword. This is the property the /chat version
// couldn't guarantee.
//
// Integration binding: we don't set integrationId on the tool config. For
// chat-triggered runs the host resolves a memory tool's integration from the
// connection owner's default memory connection (defaultIntegrationIdsByType) and
// injects the chat thread id as the memory threadId, so save + search share the
// same scope automatically. Requires the Telegram connection owner to also own a
// memory connection (both are the admin in this deployment).
const SAVE_TOOL = "memory/save-memory";
const SEARCH_TOOL = "memory/search-memory";
const TELEGRAM_WF = /telegram/i;

test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "telegram");
  await requirePluginInstalled(page, "memory");
  await requireConnection(page, env.telegramConnection, { running: true });
});

test("memory (agent): saves a codeword, survives /clear, and is recalled via memory_search", async ({
  page,
}) => {
  // Three human sends, each polled up to the human timeout.
  test.setTimeout(env.humanTimeoutMs * 3 + 90_000);
  const t = await resolveTelegramTarget(page);

  const agent = await getAgent(page, "default");
  expect(agent, "default agent exists").toBeTruthy();
  const original: AgentToolConfig[] = agent?.tools ?? [];

  // Attach the memory tools (preserving anything already there).
  const withMemory: AgentToolConfig[] = [
    ...original.filter(
      (x) => x.actionId !== SAVE_TOOL && x.actionId !== SEARCH_TOOL
    ),
    { actionId: SAVE_TOOL, enabled: true },
    { actionId: SEARCH_TOOL, enabled: true },
  ];
  await setAgentTools(page, "default", withMemory);

  // The agent only runs while the thread is under AI control.
  await release(page, t);

  const token = `teal-${Date.now()}`;

  try {
    // --- 1. SAVE: the agent should call memory_save and acknowledge. The
    // durable proof comes later (recall after /clear); here we just wait for the
    // run this send triggers to finish successfully so a save-time regression
    // (e.g. a schema/binding break) fails fast with a clear message.
    const saveFloor = await latestRunAt(page, TELEGRAM_WF);
    await humanStep({
      instruction:
        `Send this to your Telegram bot now:\n` +
        `  Remember this: my secret codeword is ${token}. Save it to your memory.`,
      until: async () => {
        const run = (await getRuns(page)).find(
          (r) =>
            TELEGRAM_WF.test(r.workflow?.name ?? "") &&
            (Date.parse(r.startedAt) || 0) > saveFloor
        );
        return run ? run.status !== "running" : false;
      },
      timeoutMs: env.humanTimeoutMs,
    });
    const saveRun = (await getRuns(page)).find(
      (r) =>
        TELEGRAM_WF.test(r.workflow?.name ?? "") &&
        (Date.parse(r.startedAt) || 0) > saveFloor
    );
    expect(saveRun?.status, "save-message run succeeded").toBe("success");
    // A green run is NOT enough: the model can mis-call memory_save (empty args,
    // or {key,value} instead of {content}) so nothing gets stored. But a thinking
    // model often makes a spurious empty call THEN retries correctly in the same
    // run — so don't fail on the presence of an error, fail only if NO
    // memory_save call succeeded. Fails fast here rather than letting the recall
    // step time out 3 minutes later on a truly-empty memory.
    const saves = (await runToolOutcomes(page, (saveRun as RunRow).id)).filter(
      (o) => o.name === "memory_save"
    );
    expect(saves.length, "memory_save was called").toBeGreaterThan(0);
    expect(
      saves.some((o) => o.ok),
      `at least one memory_save succeeded (errors: ${saves
        .map((o) => o.error)
        .filter(Boolean)
        .join("; ")})`
    ).toBe(true);

    // --- 2. /clear: wipe the conversational history so the codeword is gone
    // from context. Memory rows persist (separate table), so the only surviving
    // copy is in memory — recall MUST go through memory_search.
    await humanStep({
      instruction:
        "Now send /clear to your Telegram bot (wipes chat history, keeps memory).",
      until: async () => (await getMessages(page, t)).length === 0,
      timeoutMs: env.humanTimeoutMs,
    });

    // --- 3. RECALL: with empty context, the agent must search memory to answer.
    // Proof = the saved token reappears in a fresh AI assistant reply.
    const recallFloor = await latestRunAt(page, TELEGRAM_WF);
    await humanStep({
      instruction:
        "Now send this to your Telegram bot:\n" +
        "  What is my secret codeword? Search your memory before answering.",
      until: async () => {
        const msgs = await getMessages(page, t);
        return msgs.some(
          (m) =>
            m.role === "assistant" &&
            m.source !== "human" &&
            contentText(m.content).includes(token)
        );
      },
      timeoutMs: env.humanTimeoutMs,
    });

    // Regression guard: the recall run itself must reach success (not error
    // mid-tool-call). The assistant text can land a beat before the run row
    // flips terminal, so poll to a terminal state rather than reading once.
    await expect
      .poll(
        async () => {
          const run = (await getRuns(page)).find(
            (r) =>
              TELEGRAM_WF.test(r.workflow?.name ?? "") &&
              (Date.parse(r.startedAt) || 0) > recallFloor
          );
          return run && run.status !== "running" ? run.status : null;
        },
        {
          message: "recall-message run did not reach a terminal state",
          timeout: 30_000,
        }
      )
      .toBe("success");
  } finally {
    // Cleanup: restore the default agent's original tool set.
    await setAgentTools(page, "default", original);
    const restored = await getAgent(page, "default");
    const stillThere = (restored?.tools ?? []).some(
      (x) =>
        (x.actionId === SAVE_TOOL || x.actionId === SEARCH_TOOL) &&
        !original.some((o) => o.actionId === x.actionId)
    );
    expect(stillThere, "memory tools removed on cleanup").toBe(false);
  }
});
