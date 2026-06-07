import { expect, test } from "@playwright/test";
import { env } from "./helpers/env.ts";
import { humanStep } from "./helpers/human-step.ts";
import {
  requireConnection,
  requirePluginInstalled,
} from "./helpers/preflight.ts";
import {
  contentText,
  getAgent,
  getMessages,
  resolveWhatsappTarget,
  setAgentTools,
  type AgentToolConfig,
  type ChatMessage,
} from "./helpers/whatsapp-api.ts";

// Hybrid: a WhatsApp connection always runs the agent with slug "default". To
// exercise the required-tool-approval gate we temporarily add a read-only tool
// (workflow-builder/list-agents) to that agent with requireApproval:true, drive
// it with a real inbound message, approve via the link the bot delivers, and
// confirm the agent resumed. The agent's original tools are restored in finally
// (the "cleanup the agent" step) so the default agent is left untouched.
const GATED_TOOL = "workflow-builder/list-agents";

test.beforeEach(async ({ page }) => {
  await requirePluginInstalled(page, "whatsapp");
  await requirePluginInstalled(page, "workflow-builder");
  await requireConnection(page, env.whatsappConnection, { running: true });
});

test("whatsapp: agent tool gated by requireApproval pauses then runs after approval", async ({
  page,
}) => {
  test.setTimeout(env.humanTimeoutMs + 90_000);
  const t = await resolveWhatsappTarget(page);

  const agent = await getAgent(page, "default");
  expect(agent, "default agent exists").toBeTruthy();
  const original: AgentToolConfig[] = agent?.tools ?? [];

  // Add the gated tool (preserving any existing tools).
  const gated: AgentToolConfig[] = [
    ...original.filter((x) => x.actionId !== GATED_TOOL),
    { actionId: GATED_TOOL, enabled: true, requireApproval: true },
  ];
  await setAgentTools(page, "default", gated);

  // Strong, automated assertion: the gate is actually persisted.
  const afterSet = await getAgent(page, "default");
  expect(
    afterSet?.tools.find((x) => x.actionId === GATED_TOOL)?.requireApproval,
    "gated tool persisted with requireApproval"
  ).toBe(true);

  try {
    const seen = new Set((await getMessages(page, t)).map(msgKey));
    await humanStep({
      instruction:
        `Send this to your WhatsApp bot now:  list my agents\n` +
        `  The bot should reply with an APPROVAL LINK (a "Review approval" button).\n` +
        `  Open it, tap Approve, and wait for the bot to answer with the agent list.`,
      // Observable we can poll black-box: after approval the agent resumes and
      // posts a fresh assistant reply. (The approval request/link itself is a
      // fire-and-forget adapter push and isn't reliably stored.)
      until: async () => {
        const msgs = await getMessages(page, t);
        return msgs.some(
          (m) => m.role === "assistant" && m.source !== "human" && !seen.has(msgKey(m))
        );
      },
      timeoutMs: env.humanTimeoutMs,
    });
  } finally {
    // Cleanup: restore the agent's original tool set.
    await setAgentTools(page, "default", original);
    const restored = await getAgent(page, "default");
    expect(
      restored?.tools.some((x) => x.actionId === GATED_TOOL),
      "gated tool removed on cleanup"
    ).toBe(false);
  }
});

// Text-only key: attachment parts carry presigned URLs that change per GET.
function msgKey(m: ChatMessage): string {
  return `${m.createdAt ?? ""}|${m.role}|${m.source ?? ""}|${contentText(m.content)}`;
}
