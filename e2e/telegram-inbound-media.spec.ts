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
  hasAttachmentPart,
  resolveTelegramTarget,
  updateSettings,
  type ChatMessage,
} from "./helpers/telegram-api.ts";

// Hybrid: only a human can send media FROM Telegram. For each media class we
// snapshot the thread, ask you to send that type to the bot, then poll
// GET .../messages until a NEW inbound (role=user) message carrying the expected
// attachment part shows up. video/mp4 is added to the allowlist up front so the
// video case isn't dropped on the way in; settings are restored at the end.

interface InboundCase {
  label: string;
  hint: string;
  partType: "image" | "file";
}

const CASES: InboundCase[] = [
  { label: "image", hint: "a photo/image", partType: "image" },
  { label: "document", hint: "a PDF or document", partType: "file" },
  { label: "audio", hint: "a voice note or audio file", partType: "file" },
  { label: "video", hint: "a short video", partType: "file" },
];

test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "telegram");
  await requireConnection(page, env.telegramConnection, { running: true });
});

test("telegram: inbound media (user → bot) of each type is stored", async ({
  page,
}) => {
  test.setTimeout(env.humanTimeoutMs * CASES.length + 60_000);
  const t = await resolveTelegramTarget(page);
  const prev = await getSettings(page, t.integrationId);

  const base = prev.allowedAttachmentMimeTypes ?? [];
  if (!base.includes("video/mp4")) {
    await updateSettings(page, t.integrationId, {
      allowedAttachmentMimeTypes: [...base, "video/mp4"],
    });
  }

  try {
    for (const c of CASES) {
      // Only count messages newer than the marker we capture right before asking.
      const seen = new Set((await getMessages(page, t)).map(msgKey));
      await humanStep({
        instruction: `Send ${c.hint} to your Telegram bot now (testing inbound ${c.label}).`,
        until: async () => {
          const msgs = await getMessages(page, t);
          return msgs.some(
            (m) =>
              m.role === "user" &&
              !seen.has(msgKey(m)) &&
              hasAttachmentPart(m.content, c.partType)
          );
        },
        timeoutMs: env.humanTimeoutMs,
      });
    }
  } finally {
    await updateSettings(page, t.integrationId, {
      allowedAttachmentMimeTypes: prev.allowedAttachmentMimeTypes ?? null,
    });
  }
});

function msgKey(m: ChatMessage): string {
  return `${m.createdAt ?? ""}|${m.role}|${
    typeof m.content === "string" ? m.content : JSON.stringify(m.content)
  }`;
}
