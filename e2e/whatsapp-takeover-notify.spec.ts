import { test } from "@playwright/test";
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
  release,
  resolveWhatsappTarget,
  takeover,
  updateSettings,
} from "./helpers/whatsapp-api.ts";

// Hybrid: the ack/release system messages are fire-and-forget pushes to the chat
// adapter and are NOT stored in thread history (confirmed against the host), so
// no API can observe them. We verify delivery by having YOU attest: after each
// system message lands in WhatsApp, reply a marker word to the bot, which DOES
// get stored as an inbound message we can poll for.
test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "whatsapp");
  await requireConnection(page, env.whatsappConnection, { running: true });
});

test("whatsapp: ack message on takeover, release message on hand-back", async ({
  page,
}) => {
  test.setTimeout(env.humanTimeoutMs * 2 + 60_000);
  const t = await resolveWhatsappTarget(page);
  const prev = await getSettings(page, t.integrationId);

  const ack = `A human is joining this chat. [e2e-ack]`;
  const rel = `The human has left. The assistant is back. [e2e-release]`;
  await updateSettings(page, t.integrationId, {
    takeoverAckMessage: ack,
    takeoverReleaseMessage: rel,
  });

  try {
    // Ensure a real off→on transition so the ack fires.
    await release(page, t);
    await takeover(page, t);
    await humanStep({
      instruction:
        `Check WhatsApp: the bot should have sent "${ack}".\n` +
        `  If you SAW it, reply the word SAW-ACK to the bot.`,
      until: () => seenMarker(page, t, "SAW-ACK"),
      timeoutMs: env.humanTimeoutMs,
    });

    await release(page, t);
    await humanStep({
      instruction:
        `Check WhatsApp: the bot should have sent "${rel}".\n` +
        `  If you SAW it, reply the word SAW-REL to the bot.`,
      until: () => seenMarker(page, t, "SAW-REL"),
      timeoutMs: env.humanTimeoutMs,
    });
  } finally {
    await updateSettings(page, t.integrationId, {
      takeoverAckMessage: prev.takeoverAckMessage ?? null,
      takeoverReleaseMessage: prev.takeoverReleaseMessage ?? null,
    });
    await release(page, t);
  }
});

async function seenMarker(
  page: Parameters<typeof getMessages>[0],
  t: Parameters<typeof getMessages>[1],
  marker: string
): Promise<boolean> {
  const msgs = await getMessages(page, t);
  return msgs.some(
    (m) => m.role === "user" && contentText(m.content).toUpperCase().includes(marker)
  );
}
