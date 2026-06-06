import { expect } from "@playwright/test";

const BANNER = "=".repeat(64);

/**
 * Pause the test for a real-world human action (scan a QR, send a WhatsApp /
 * Telegram message from your phone), then poll until the resulting state shows
 * up in the app. Neither Playwright nor an AI agent can send the message for
 * you, so the test simply: (1) prints a loud instruction, (2) polls `until`
 * for the effect.
 *
 * @param instruction  What you (the human) must do now.
 * @param until        Async predicate; resolves true once the effect is visible.
 * @param timeoutMs    How long to wait for you before failing.
 * @param intervalMs   Poll cadence.
 */
export async function humanStep({
  instruction,
  until,
  timeoutMs,
  intervalMs = 2000,
}: {
  instruction: string;
  until: () => Promise<boolean>;
  timeoutMs: number;
  intervalMs?: number;
}): Promise<void> {
  // eslint-disable-next-line no-console
  console.log(
    `\n${BANNER}\nACTION REQUIRED (you have ${Math.round(timeoutMs / 1000)}s):\n\n  ${instruction}\n\nWaiting for the result...\n${BANNER}\n`
  );

  await expect
    .poll(() => until(), {
      message: `Timed out waiting for human action: ${instruction}`,
      timeout: timeoutMs,
      intervals: Array.from({ length: 64 }, () => intervalMs),
    })
    .toBe(true);

  // eslint-disable-next-line no-console
  console.log(`\nDetected the result. Continuing.\n`);
}
