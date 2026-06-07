import type { Page } from "@playwright/test";
import { resolveChatTarget, type TelegramTarget } from "./telegram-api.ts";

// WhatsApp shares the connection-type-agnostic chat-connections helpers with
// Telegram (takeover/reply/settings/messages/agent/runs all key off an
// integrationId + threadId, not the adapter). Re-export them here so the
// whatsapp specs read against a "whatsapp-api" surface, and add the only
// type-specific piece: resolving the WhatsApp connection target.
export {
  getThreadMeta,
  getMessages,
  takeover,
  release,
  replyText,
  replyFile,
  getSettings,
  updateSettings,
  getAgent,
  setAgentTools,
  getRuns,
  latestRunAt,
  runToolErrors,
  runToolOutcomes,
  contentText,
  hasAttachmentPart,
  type ChatMessage,
  type ConnectionSettings,
  type AgentToolConfig,
  type RunRow,
} from "./telegram-api.ts";

export type WhatsappTarget = TelegramTarget;

/** Locate the WhatsApp connection + its first thread. */
export function resolveWhatsappTarget(page: Page): Promise<WhatsappTarget> {
  return resolveChatTarget(page, "whatsapp");
}
