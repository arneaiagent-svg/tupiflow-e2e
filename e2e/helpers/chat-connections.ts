import type { Page } from "@playwright/test";

export const CHAT_CONNECTIONS_URL = "/chat-connections";

/**
 * A black-box "activity" token for a chat connection, read from
 * GET /api/chat-connections. Combines the thread count with the newest thread
 * `updatedAt` so the token strictly changes whenever an inbound message is
 * processed for that connection — a brand-new thread appears, or an existing
 * thread is bumped. Returns "0:0" when the connection has no threads yet (or the
 * request fails), so a first-ever message still registers as a change.
 *
 * Used as the inbound-message signal for the Telegram hybrid spec: Telegram
 * threads surface on the /chat-connections page, so we don't need the telemetry
 * plugin to observe that a message was handled.
 *
 * @param connectionType Plugin type (e.g. "telegram") or a substring of the
 *                       connection's display name to match.
 */
export async function readChatActivity(
  page: Page,
  connectionType: string
): Promise<string> {
  const res = await page.request.get("/api/chat-connections");
  if (!res.ok()) return "0:0";
  const body = await res.json();
  const conns = body.connections ?? body.groups ?? [];
  const needle = connectionType.toLowerCase();
  const conn = conns.find(
    (c: { type?: string; name?: string }) =>
      c.type?.toLowerCase() === needle ||
      (c.name?.toLowerCase().includes(needle) ?? false)
  );
  const threads: Array<{ updatedAt?: string }> = conn?.threads ?? [];
  let maxUpdated = 0;
  for (const t of threads) {
    const ms = Date.parse(t.updatedAt ?? "");
    if (Number.isFinite(ms) && ms > maxUpdated) maxUpdated = ms;
  }
  return `${threads.length}:${maxUpdated}`;
}
