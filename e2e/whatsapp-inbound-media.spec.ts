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
  getRuns,
  getSettings,
  hasAttachmentPart,
  latestRunAt,
  release,
  resolveWhatsappTarget,
  updateSettings,
  type ChatMessage,
} from "./helpers/whatsapp-api.ts";

// The WhatsApp connection's workflow is named exactly "bot" (Telegram's is
// "telegram bot"); match it exactly so we don't also pick up telegram runs.
const WHATSAPP_WF = /^bot$/i;

// Hybrid: only a human can send media FROM WhatsApp. For each media class we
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
  await requirePluginInstalled(page, "whatsapp");
  await requireConnection(page, env.whatsappConnection, { running: true });
});

test("whatsapp: inbound media (user → bot) of each type is stored", async ({
  page,
}) => {
  test.setTimeout(env.humanTimeoutMs * CASES.length + 60_000);
  const t = await resolveWhatsappTarget(page);
  const prev = await getSettings(page, t.integrationId);

  const base = prev.allowedAttachmentMimeTypes ?? [];
  if (!base.includes("video/mp4")) {
    await updateSettings(page, t.integrationId, {
      allowedAttachmentMimeTypes: [...base, "video/mp4"],
    });
  }

  // The agent only runs while the thread is under AI control.
  await release(page, t);

  try {
    for (const c of CASES) {
      // Snapshot messages + the newest run, both captured right before asking.
      const seen = new Set((await getMessages(page, t)).map(msgKey));
      const runFloor = await latestRunAt(page, WHATSAPP_WF);
      await humanStep({
        instruction: `Send ${c.hint} to your WhatsApp bot now (testing inbound ${c.label}).`,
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

      // Regression guard: storage alone isn't enough — the agent must actually
      // process the attachment. Wait for the run this send triggered to reach a
      // terminal state and assert it did NOT error (a malformed file/video part
      // used to throw "messages do not match the ModelMessage[] schema").
      await expect
        .poll(
          async () => {
            const run = (await getRuns(page)).find(
              (r) =>
                WHATSAPP_WF.test(r.workflow?.name ?? "") &&
                (Date.parse(r.startedAt) || 0) > runFloor
            );
            return run && run.status !== "running" ? run.status : null;
          },
          {
            message: `${c.label}: agent run did not reach a terminal state`,
            timeout: 30_000,
          }
        )
        .toBe("success");
    }
  } finally {
    await updateSettings(page, t.integrationId, {
      allowedAttachmentMimeTypes: prev.allowedAttachmentMimeTypes ?? null,
    });
  }
});

// Key on createdAt + role + TEXT only. Attachment parts carry presigned S3 URLs
// that are regenerated on every GET, so serializing full content would make an
// unchanged message look new on each poll (false positive).
function msgKey(m: ChatMessage): string {
  return `${m.createdAt ?? ""}|${m.role}|${m.source ?? ""}|${contentText(m.content)}`;
}
