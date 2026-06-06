import { expect, test } from "@playwright/test";
import {
  CHAT_CONNECTIONS_URL,
  readChatActivity,
} from "./helpers/chat-connections.ts";
import { env } from "./helpers/env.ts";
import { humanStep } from "./helpers/human-step.ts";
import {
  requireConnection,
  requirePluginInstalled,
} from "./helpers/preflight.ts";

// Fail fast BEFORE prompting you to send a message.
test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "telegram");
  await requireConnection(page, env.telegramConnection, { running: true });
});

// Hybrid: drive a real inbound Telegram message and confirm the app processed
// it. Telegram threads surface on the /chat-connections page, so we use that as
// the observable (no telemetry plugin required): confirm the connection shows in
// the chat console, snapshot its thread activity, then ask the human to send a
// real Telegram message and poll GET /api/chat-connections until that activity
// advances (a new thread, or an existing thread bumped).
test("telegram: process an inbound message", async ({ page }) => {
  test.setTimeout(env.humanTimeoutMs + 60_000);

  await page.goto(CHAT_CONNECTIONS_URL);

  // Confirm the Telegram connection is present in the chat console.
  await expect(page.getByText(/telegram/i).first()).toBeVisible({
    timeout: 30_000,
  });

  const before = await readChatActivity(page, "telegram");

  await humanStep({
    instruction:
      "Send a message (e.g. 'e2e ping') to your Telegram bot now.",
    until: async () => {
      const after = await readChatActivity(page, "telegram");
      return after !== before;
    },
    timeoutMs: env.humanTimeoutMs,
  });
});
