import { expect, test } from "@playwright/test";
import { env } from "./helpers/env.ts";
import { humanStep } from "./helpers/human-step.ts";
import {
  requireConnection,
  requirePluginInstalled,
} from "./helpers/preflight.ts";
import {
  getMessages,
  getSettings,
  getThreadMeta,
  release,
  resolveTelegramTarget,
  updateSettings,
} from "./helpers/telegram-api.ts";

// Hybrid: both flows are driven by an inbound message only a human can send.
test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "telegram");
  await requireConnection(page, env.telegramConnection, { running: true });
});

test("telegram: a trigger keyword auto-flips the thread into human takeover", async ({
  page,
}) => {
  test.setTimeout(env.humanTimeoutMs + 60_000);
  const t = await resolveTelegramTarget(page);
  const prev = await getSettings(page, t.integrationId);

  // Unique keyword so we don't collide with normal traffic.
  const keyword = `e2ehumanplease`;
  await updateSettings(page, t.integrationId, { triggerKeywords: [keyword] });
  // Start under AI control so the keyword causes a real off→on transition.
  await release(page, t);

  try {
    await humanStep({
      instruction: `Send a message containing "${keyword}" to your Telegram bot now.`,
      until: async () => (await getThreadMeta(page, t)).humanControl === true,
      timeoutMs: env.humanTimeoutMs,
    });
    // The keyword path sets a takeover summary naming the matched word.
    const meta = await getThreadMeta(page, t);
    expect(meta.humanControl).toBe(true);
  } finally {
    await updateSettings(page, t.integrationId, {
      triggerKeywords: prev.triggerKeywords ?? [],
    });
    await release(page, t);
  }
});

test("telegram: the /clear command wipes thread history", async ({ page }) => {
  test.setTimeout(env.humanTimeoutMs * 2 + 60_000);
  const t = await resolveTelegramTarget(page);

  // /clear deletes connection_thread_messages and replies with a confirmation,
  // but that confirmation is a fire-and-forget adapter push (not persisted), so
  // we can't assert on its text. The durable, observable effect is that thread
  // history becomes EMPTY. Self-contained: first populate (so the thread isn't
  // already empty), then clear.
  await humanStep({
    instruction:
      "Send any message (e.g. 'hi') to your Telegram bot now to seed history.",
    until: async () => (await getMessages(page, t)).length > 0,
    timeoutMs: env.humanTimeoutMs,
  });

  await humanStep({
    instruction:
      "Now send /clear to your Telegram bot (clears this thread's history).",
    until: async () => (await getMessages(page, t)).length === 0,
    timeoutMs: env.humanTimeoutMs,
  });
});
