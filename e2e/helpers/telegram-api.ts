import { expect, type APIResponse, type Page } from "@playwright/test";

// Thin black-box HTTP helpers for the Telegram chat-connection flows. Everything
// goes through the authenticated `page.request` context (admin storageState), so
// these mirror exactly what the operator console calls — no source imports.

export interface TelegramTarget {
  integrationId: string;
  threadId: string;
  chatId: string | null;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | Array<{ type: string; [k: string]: unknown }>;
  source?: "ai" | "human" | null;
  humanUserId?: string | null;
  createdAt?: string;
}

/**
 * Locate a chat connection of `type` + its first thread from
 * GET /api/chat-connections. The chat-connections API is connection-type
 * agnostic (telegram, whatsapp, …), so every helper below works against any
 * resolved target — only this lookup is type-specific.
 */
export async function resolveChatTarget(
  page: Page,
  type: string
): Promise<TelegramTarget> {
  const res = await page.request.get("/api/chat-connections");
  expect(res.ok(), "GET /api/chat-connections").toBeTruthy();
  const body = await res.json();
  const conn = (body.connections ?? []).find(
    (c: { type?: string }) => c.type === type
  );
  if (!conn) throw new Error(`No ${type} connection on /api/chat-connections.`);
  const thread = (conn.threads ?? [])[0];
  if (!thread) {
    throw new Error(
      `${type} connection has no thread yet. DM the bot once so a thread exists.`
    );
  }
  return {
    integrationId: conn.id,
    threadId: thread.threadId,
    chatId: thread.chatId ?? null,
  };
}

/** Locate the Telegram connection + its first thread. */
export function resolveTelegramTarget(page: Page): Promise<TelegramTarget> {
  return resolveChatTarget(page, "telegram");
}

export async function getThreadMeta(
  page: Page,
  t: TelegramTarget
): Promise<{
  humanControl: boolean;
  takeoverSummary: string | null;
  needsHumanReply: boolean;
}> {
  const res = await page.request.get(
    `/api/chat-connections/${enc(t.integrationId)}/threads/${enc(t.threadId)}`
  );
  expect(res.ok(), "GET thread meta").toBeTruthy();
  return res.json();
}

export async function getMessages(
  page: Page,
  t: TelegramTarget,
  limit = 200
): Promise<ChatMessage[]> {
  const res = await page.request.get(
    `/api/chat-connections/${enc(t.integrationId)}/threads/${enc(t.threadId)}/messages?limit=${limit}`
  );
  expect(res.ok(), "GET messages").toBeTruthy();
  const body = await res.json();
  return body.messages ?? [];
}

export function takeover(page: Page, t: TelegramTarget): Promise<APIResponse> {
  return page.request.post(
    `/api/chat-connections/${enc(t.integrationId)}/threads/${enc(t.threadId)}/takeover`,
    { data: {} }
  );
}

export function release(page: Page, t: TelegramTarget): Promise<APIResponse> {
  return page.request.delete(
    `/api/chat-connections/${enc(t.integrationId)}/threads/${enc(t.threadId)}/takeover`
  );
}

/** Send a text reply as the human operator (requires the thread in takeover). */
export function replyText(
  page: Page,
  t: TelegramTarget,
  text: string
): Promise<APIResponse> {
  return page.request.post(
    `/api/chat-connections/${enc(t.integrationId)}/threads/${enc(t.threadId)}/reply`,
    { data: { text } }
  );
}

/** Send a file reply as the human operator (multipart). */
export function replyFile(
  page: Page,
  t: TelegramTarget,
  file: { name: string; mimeType: string; buffer: Buffer },
  text = ""
): Promise<APIResponse> {
  return page.request.post(
    `/api/chat-connections/${enc(t.integrationId)}/threads/${enc(t.threadId)}/reply`,
    { multipart: { text, file } }
  );
}

export interface ConnectionSettings {
  allowedAttachmentMimeTypes: string[] | null;
  triggerKeywords?: string[];
  humanTakeoverDisabled?: boolean;
  takeoverAckMessage?: string | null;
  takeoverReleaseMessage?: string | null;
}

export async function getSettings(
  page: Page,
  integrationId: string
): Promise<ConnectionSettings> {
  const res = await page.request.get(
    `/api/connections/${enc(integrationId)}/settings`
  );
  expect(res.ok(), "GET connection settings").toBeTruthy();
  return res.json();
}

export async function updateSettings(
  page: Page,
  integrationId: string,
  patch: Partial<ConnectionSettings>
): Promise<ConnectionSettings> {
  const res = await page.request.put(
    `/api/connections/${enc(integrationId)}/settings`,
    { data: patch }
  );
  expect(res.ok(), `PUT connection settings: ${await safeBody(res)}`).toBeTruthy();
  return res.json();
}

export interface AgentToolConfig {
  actionId: string;
  enabled: boolean;
  requireApproval?: boolean;
  integrationId?: string;
}

export async function getAgent(
  page: Page,
  slug: string
): Promise<{ slug: string; tools: AgentToolConfig[] } | null> {
  const res = await page.request.get(`/api/agents/${enc(slug)}`);
  if (res.status() === 404) return null;
  expect(res.ok(), "GET agent").toBeTruthy();
  return res.json();
}

export async function setAgentTools(
  page: Page,
  slug: string,
  tools: AgentToolConfig[]
): Promise<void> {
  const res = await page.request.put(`/api/agents/${enc(slug)}/tools`, {
    data: { tools },
  });
  expect(res.ok(), `PUT agent tools: ${await safeBody(res)}`).toBeTruthy();
}

export interface StepResult {
  success: boolean;
  data?: { id?: string; results?: Array<{ id: string; content?: string }> } & Record<
    string,
    unknown
  >;
  error?: { message: string };
}

/** First integration of `type` (default "memory") from GET /api/integrations. */
export async function resolveIntegrationId(
  page: Page,
  type = "memory"
): Promise<string> {
  const res = await page.request.get("/api/integrations");
  expect(res.ok(), "GET /api/integrations").toBeTruthy();
  const body = await res.json();
  const list: Array<{ id: string; type: string }> = Array.isArray(body)
    ? body
    : (body.integrations ?? []);
  const found = list.find((i) => i.type === type);
  if (!found) throw new Error(`No ${type} integration on /api/integrations.`);
  return found.id;
}

/**
 * Invoke a plugin action directly through POST /api/tools/test (no agent, no
 * LLM) — the deterministic path used to set up/tear down state a spec depends on.
 */
export async function invokeTool(
  page: Page,
  actionId: string,
  integrationId: string,
  input: Record<string, unknown>
): Promise<StepResult> {
  const res = await page.request.post("/api/tools/test", {
    data: { actionId, integrationId, input },
  });
  expect(res.ok(), `POST tools/test ${actionId}: ${await safeBody(res)}`).toBeTruthy();
  const body = (await res.json()) as { result?: StepResult };
  if (!body.result) throw new Error(`tools/test ${actionId} returned no result.`);
  return body.result;
}

/**
 * Delete every memory row for `threadId` via the deterministic /tools path, so a
 * spec starts from an empty memory (e.g. so the agent genuinely INSERTS rather
 * than UPDATEs a leftover). Returns the number of rows deleted.
 */
export async function purgeThreadMemory(
  page: Page,
  integrationId: string,
  threadId: string
): Promise<number> {
  const listed = await invokeTool(page, "memory/list-memory", integrationId, {
    threadId,
  });
  const rows = listed.data?.results ?? [];
  for (const row of rows) {
    await invokeTool(page, "memory/delete-memory", integrationId, {
      memoryId: row.id,
    });
  }
  return rows.length;
}

export interface RunRow {
  id: string;
  status: "running" | "success" | "error" | string;
  startedAt: string;
  error?: string | null;
  workflow?: { id: string; name: string } | null;
  workflowRunId?: string;
}

/** Recent workflow runs (newest first) from the dashboard runs API. */
export async function getRuns(page: Page, pageSize = 20): Promise<RunRow[]> {
  const res = await page.request.get(
    `/api/dashboard/runs?page=1&pageSize=${pageSize}`
  );
  expect(res.ok(), "GET dashboard runs").toBeTruthy();
  const body = await res.json();
  return body.runs ?? [];
}

/** Newest run startedAt for a workflow whose name matches `nameRe` (ms, or 0). */
export async function latestRunAt(page: Page, nameRe: RegExp): Promise<number> {
  const runs = await getRuns(page);
  const mine = runs.filter((r) => nameRe.test(r.workflow?.name ?? ""));
  return mine.reduce((max, r) => Math.max(max, Date.parse(r.startedAt) || 0), 0);
}

/**
 * Tool-call errors inside a run, as `"toolName: message"` strings. The workflow
 * can report status:"success" even when a tool threw (the agent recovers and
 * still emits text), so a green run is NOT proof the tools worked — scan the
 * tool-result parts in the run detail for `error`. Returns [] if the run is
 * clean or the detail can't be read.
 */
export async function runToolErrors(
  page: Page,
  execId: string
): Promise<string[]> {
  const res = await page.request.get(`/api/dashboard/runs/${enc(execId)}`);
  if (!res.ok()) return [];
  const detail = await res.json();
  const errors: string[] = [];
  const seen = new WeakSet<object>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (seen.has(node as object)) return;
    seen.add(node as object);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.type === "tool-result") {
      const out = obj.output as { error?: unknown } | undefined;
      if (out && typeof out.error === "string" && out.error) {
        errors.push(`${String(obj.toolName ?? "tool")}: ${out.error}`);
      }
    }
    for (const v of Object.values(obj)) walk(v);
  };
  walk(detail);
  return errors;
}

export interface ToolOutcome {
  name: string;
  ok: boolean;
  error: string | null;
}

/**
 * Every tool-result in a run as `{name, ok, error}`. Unlike runToolErrors this
 * keeps successes too, so a caller can tell "the tool errored once then a retry
 * succeeded" (model self-correction) from "every call failed". A green run can
 * contain both an errored and a successful call to the same tool.
 */
export async function runToolOutcomes(
  page: Page,
  execId: string
): Promise<ToolOutcome[]> {
  const res = await page.request.get(`/api/dashboard/runs/${enc(execId)}`);
  if (!res.ok()) return [];
  const detail = await res.json();
  const outcomes: ToolOutcome[] = [];
  const seen = new WeakSet<object>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (seen.has(node as object)) return;
    seen.add(node as object);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.type === "tool-result") {
      const out = obj.output as { error?: unknown } | undefined;
      const error =
        out && typeof out.error === "string" && out.error ? out.error : null;
      outcomes.push({
        name: String(obj.toolName ?? "tool"),
        ok: error === null,
        error,
      });
    }
    for (const v of Object.values(obj)) walk(v);
  };
  walk(detail);
  return outcomes;
}

/** Flatten a message's content to plain text (drops non-text parts). */
export function contentText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .map((p) => {
      const text = (p as { text?: unknown }).text;
      return p.type === "text" && typeof text === "string" ? text : "";
    })
    .join(" ");
}

/** True if a message carries a non-text (image/file) attachment part. */
export function hasAttachmentPart(
  content: ChatMessage["content"],
  partType?: "image" | "file"
): boolean {
  if (typeof content === "string") return false;
  return content.some((p) =>
    partType ? p.type === partType : p.type === "image" || p.type === "file"
  );
}

const enc = encodeURIComponent;

async function safeBody(res: APIResponse): Promise<string> {
  try {
    return (await res.text()).slice(0, 200);
  } catch {
    return `status ${res.status()}`;
  }
}
