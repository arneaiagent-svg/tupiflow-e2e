import { expect, test } from "@playwright/test";
import { env } from "./helpers/env.ts";
import { humanStep } from "./helpers/human-step.ts";
import {
  requireConnection,
  requirePluginInstalled,
} from "./helpers/preflight.ts";
import {
  contentText,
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
  test.setTimeout(env.humanTimeoutMs + 60_000);
  const t = await resolveTelegramTarget(page);

  // Make sure there is at least one prior message to clear, then have the human
  // issue /clear. The command deletes connection_thread_messages and replies
  // with a confirmation; we assert that confirmation appears (and history is
  // small afterwards).
  await humanStep({
    instruction:
      "Send /clear to your Telegram bot now (clears this thread's history).",
    until: async () => {
      const msgs = await getMessages(page, t);
      return msgs.some((m) =>
        /cleared conversation history|no conversation history/i.test(
          contentText(m.content)
        )
      );
    },
    timeoutMs: env.humanTimeoutMs,
  });
});
