import { expect, test } from "@playwright/test";
import { env } from "./helpers/env.ts";
import {
  requireConnection,
  requirePluginInstalled,
} from "./helpers/preflight.ts";
import {
  contentText,
  getMessages,
  getThreadMeta,
  release,
  replyText,
  resolveTelegramTarget,
  takeover,
} from "./helpers/telegram-api.ts";

// Fully automated: human takeover is operator-driven over HTTP (no phone action),
// so it lives in the `automated` project. Each test restores the thread to
// AI-control on the way out so reruns are clean.
test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "telegram");
  await requireConnection(page, env.telegramConnection, { running: true });
});

test("telegram: human takeover lifecycle (take over → reply → release)", async ({
  page,
}) => {
  const t = await resolveTelegramTarget(page);

  // Start from AI control regardless of prior state.
  await release(page, t);
  expect((await getThreadMeta(page, t)).humanControl).toBe(false);

  // Take over.
  const takeRes = await takeover(page, t);
  expect(takeRes.ok(), "POST takeover").toBeTruthy();
  expect(await takeRes.json()).toMatchObject({ humanControl: true });
  expect((await getThreadMeta(page, t)).humanControl).toBe(true);

  // Reply as human; the message must land with source=human.
  const marker = `e2e-takeover-${Date.now()}`;
  const replyRes = await replyText(page, t, marker);
  expect(replyRes.ok(), "POST reply").toBeTruthy();
  const replyBody = await replyRes.json();
  expect(replyBody.message).toMatchObject({ source: "human" });

  const msgs = await getMessages(page, t);
  const human = msgs.find(
    (m) => m.source === "human" && contentText(m.content).includes(marker)
  );
  expect(human, "human reply present in thread history").toBeTruthy();

  // Release: control returns to AI and the takeover summary clears.
  const relRes = await release(page, t);
  expect(relRes.ok(), "DELETE takeover").toBeTruthy();
  expect(await relRes.json()).toMatchObject({ humanControl: false });
  const after = await getThreadMeta(page, t);
  expect(after.humanControl).toBe(false);
  expect(after.takeoverSummary).toBeNull();
});

// NOTE: takeoverAckMessage / takeoverReleaseMessage are fire-and-forget pushes
// to the chat adapter (sendThreadReply → thread.post) and are NOT persisted to
// connection_thread_messages, so they can't be asserted via GET messages. Their
// delivery is verified by a human in telegram-takeover-notify.spec.ts (hybrid).
