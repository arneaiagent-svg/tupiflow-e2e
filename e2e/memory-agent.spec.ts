import { expect, test } from "@playwright/test";

// SECOND-TIER integration test: memory through a real agent in /chat. Slower and
// nondeterministic (the LLM decides whether to call the tools), so it is a
// complement to the deterministic memory.spec.ts (/tools), not a replacement.
//
// PREREQUISITE (your point): the agent must already exist and have the memory
// tools attached + a provider selected — create it on /agents first. Set its
// display name in E2E_MEMORY_AGENT to enable this test; without it the test is
// skipped (we won't pretend to test memory against an agent that has no memory).
const MEMORY_AGENT = process.env.E2E_MEMORY_AGENT;

test.skip(
  !MEMORY_AGENT,
  "Set E2E_MEMORY_AGENT to a /chat agent that has the memory tools attached."
);

test("memory (agent): stores a fact and recalls it via the memory tools", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto("/chat");

  const input = page.getByPlaceholder(/Ask anything/i);
  await expect(input).toBeVisible({ timeout: 30_000 });

  // Switch to the memory-enabled agent.
  await page.getByRole("combobox").first().click();
  await page.getByRole("option", { name: MEMORY_AGENT as string }).click();

  const token = `teal-${Date.now()}`;
  const submit = page.getByRole("button", { name: /submit/i });

  // Store — the agent should call memory_save (tool card renders its name).
  await input.fill(
    `Please remember this fact and save it to memory: my secret codeword is ${token}.`
  );
  await submit.click();
  await expect(
    page.getByText("memory_save", { exact: false }).last()
  ).toBeVisible({ timeout: 90_000 });
  await expect(page.locator(".is-assistant").last()).toBeVisible({
    timeout: 90_000,
  });

  // Recall — the agent should call memory_search (proves retrieval, not just
  // context-window leakage)...
  await input.fill(
    "What is my secret codeword? Search your memory before answering."
  );
  await submit.click();
  await expect(
    page.getByText("memory_search", { exact: false }).last()
  ).toBeVisible({ timeout: 90_000 });

  // ...and the recalled value lands in the final assistant message.
  await expect(page.locator(".is-assistant").last()).toContainText(token, {
    timeout: 90_000,
  });
});
