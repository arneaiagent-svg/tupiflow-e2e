import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { env } from "./helpers/env.ts";
import {
  requireConnection,
  requirePluginInstalled,
} from "./helpers/preflight.ts";
import {
  getSettings,
  release,
  replyFile,
  resolveWhatsappTarget,
  takeover,
  updateSettings,
} from "./helpers/whatsapp-api.ts";

// Fully automated: drive the operator "reply with attachment" path (bot → user)
// for every media class. Real media bytes (ffmpeg-generated fixtures, shared
// with the telegram suite) so the WhatsApp adapter actually accepts them — fake
// bytes would be rejected and surface as a 500 from the reply endpoint. Sends
// real messages to the linked chat; that's expected for a black-box system test.

const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));

interface MediaCase {
  label: string;
  file: { name: string; mimeType: string; buffer: Buffer };
  expectPartType: "image" | "file";
}

const CASES: MediaCase[] = [
  { label: "image", file: f("sample.png", "image/png"), expectPartType: "image" },
  { label: "document", file: f("sample.pdf", "application/pdf"), expectPartType: "file" },
  { label: "spreadsheet/csv", file: f("sample.csv", "text/csv"), expectPartType: "file" },
  { label: "audio", file: f("sample.mp3", "audio/mpeg"), expectPartType: "file" },
  { label: "video", file: f("sample.mp4", "video/mp4"), expectPartType: "file" },
];

function f(name: string, mimeType: string) {
  return { name, mimeType, buffer: fixture(name) };
}

test.describe("whatsapp: outbound media (bot → user)", () => {
  test.beforeEach(async ({ page }) => {
    await requirePluginInstalled(page, "whatsapp");
    await requireConnection(page, env.whatsappConnection, { running: true });
  });

  test("operator can send every allowed media type, and video is enabled via settings", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const t = await resolveWhatsappTarget(page);
    const prev = await getSettings(page, t.integrationId);

    // video/mp4 isn't in the default allowlist — add it so the video case is a
    // success path rather than a 415. Restored in finally.
    const base = prev.allowedAttachmentMimeTypes ?? [];
    if (!base.includes("video/mp4")) {
      await updateSettings(page, t.integrationId, {
        allowedAttachmentMimeTypes: [...base, "video/mp4"],
      });
    }

    // Reply path requires the thread under human control.
    await takeover(page, t);

    try {
      for (const c of CASES) {
        const res = await replyFile(page, t, c.file, `e2e-${c.label}`);
        expect(res.ok(), `${c.label}: reply ${res.status()} ${await body(res)}`).toBeTruthy();
        const { message } = await res.json();
        expect(Array.isArray(message.content), `${c.label}: multimodal content`).toBeTruthy();
        const part = (message.content as Array<{ type: string; mediaType?: string }>).find(
          (p) => p.type === c.expectPartType
        );
        expect(part, `${c.label}: ${c.expectPartType} part present`).toBeTruthy();
        if (c.expectPartType === "file") {
          expect(part?.mediaType, `${c.label}: mediaType`).toBe(c.file.mimeType);
        }
      }
    } finally {
      await updateSettings(page, t.integrationId, {
        allowedAttachmentMimeTypes: prev.allowedAttachmentMimeTypes ?? null,
      });
      await release(page, t);
    }
  });

  test("disallowed mime type is rejected with 415", async ({ page }) => {
    const t = await resolveWhatsappTarget(page);
    await takeover(page, t);
    try {
      // Executable mime is never in the allowlist.
      const res = await replyFile(
        page,
        t,
        { name: "evil.exe", mimeType: "application/x-msdownload", buffer: Buffer.from("MZ") },
        "e2e-disallowed"
      );
      expect(res.status(), "disallowed mime should 415").toBe(415);
    } finally {
      await release(page, t);
    }
  });
});

async function body(res: { text(): Promise<string> }): Promise<string> {
  try {
    return (await res.text()).slice(0, 160);
  } catch {
    return "";
  }
}
