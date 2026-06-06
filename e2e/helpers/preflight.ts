import { expect, type Page } from "@playwright/test";

// Reusable prerequisite checks. Each throws a clear, actionable error when the
// precondition is missing, so a real test (especially a human-in-the-loop one)
// fails BEFORE wasting your time rather than deep inside the flow.

/** The app is reachable and the stored admin session is still valid. */
export async function requireSession(page: Page): Promise<void> {
  const res = await page.goto("/tools");
  if (!res || res.status() >= 400) {
    throw new Error(
      `App not reachable at the base URL (status ${res?.status()}). Is the prod stack up on :3000?`
    );
  }
  // A protected admin route must not bounce us to the sign-in dialog.
  if (await page.locator("#email").isVisible().catch(() => false)) {
    throw new Error(
      "Admin session invalid/expired. Delete .auth/admin.json and re-run so setup re-authenticates."
    );
  }
}

type PluginsResponse = {
  plugins: Array<{
    type: string;
    disabled: boolean;
    registry?: { name: string; status: string; version: string };
  }>;
};

/**
 * The plugin is actually installed (present in GET /api/plugins), enabled, and
 * not stuck pending a host restart. This is the most authoritative check —
 * routes/tools can be absent for many reasons, but this is the source of truth.
 */
export async function requirePluginInstalled(
  page: Page,
  name: string
): Promise<void> {
  const res = await page.request.get("/api/plugins");
  if (!res.ok()) {
    throw new Error(
      `GET /api/plugins failed (${res.status()}); cannot verify plugin "${name}".`
    );
  }
  const body = (await res.json()) as PluginsResponse;
  const plugin = body.plugins?.find(
    (p) => p.type === name || p.registry?.name === name
  );
  if (!plugin) {
    throw new Error(
      `Plugin "${name}" is NOT installed. Install it via the registry (/plugin-registry) first.`
    );
  }
  if (plugin.disabled) {
    throw new Error(
      `Plugin "${name}" is installed but DISABLED. Enable it on /plugin-registry.`
    );
  }
  if (plugin.registry && /pending/i.test(plugin.registry.status)) {
    throw new Error(
      `Plugin "${name}" is installed but PENDING HOST RESTART (status: ${plugin.registry.status}). Restart the host, then re-run.`
    );
  }
}

/** Parse "1.2.3" (ignoring any -prerelease/+build) into [major, minor, patch]. */
function parseSemver(v: string): [number, number, number] {
  const core = v.trim().replace(/^v/, "").split(/[-+]/)[0];
  const [maj, min, pat] = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
  return [maj, min, pat];
}

/** Semver core comparison: is `a` >= `b`? */
function semverGte(a: string, b: string): boolean {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) {
      return pa[i] > pb[i];
    }
  }
  return true;
}

/**
 * The INSTALLED plugin is at least `minVersion` (read from GET /api/plugins
 * registry.version). Guards against running against a stale bundle that
 * predates a required fix — the e2e attaches to the deployed build, so source
 * being newer is irrelevant until it's rebuilt + reinstalled.
 */
export async function requirePluginVersion(
  page: Page,
  name: string,
  minVersion: string
): Promise<void> {
  const res = await page.request.get("/api/plugins");
  if (!res.ok()) {
    throw new Error(
      `GET /api/plugins failed (${res.status()}); cannot verify "${name}" version.`
    );
  }
  const body = (await res.json()) as PluginsResponse;
  const plugin = body.plugins?.find(
    (p) => p.type === name || p.registry?.name === name
  );
  if (!plugin) {
    throw new Error(
      `Plugin "${name}" is NOT installed; cannot verify version >= ${minVersion}.`
    );
  }
  const version = plugin.registry?.version;
  if (!version) {
    throw new Error(
      `Plugin "${name}" exposes no registry.version in GET /api/plugins; cannot verify >= ${minVersion}.`
    );
  }
  if (!semverGte(version, minVersion)) {
    throw new Error(
      `Plugin "${name}" is v${version}, but the specs require >= ${minVersion}. ` +
        "Rebuild + reinstall the newer bundle into the deployment, then re-run."
    );
  }
}

/** A plugin action is registered AND configured (has its integration). */
export async function requireToolConfigured(
  page: Page,
  actionId: string
): Promise<void> {
  await page.goto("/tools");
  await page.getByPlaceholder(/Search tools/i).fill(actionId.split("/")[0]);
  const button = page.getByRole("button").filter({ hasText: actionId }).first();
  if (!(await button.isVisible().catch(() => false))) {
    throw new Error(
      `Tool "${actionId}" is not registered. Is the plugin installed and discovered?`
    );
  }
  await button.click();
  const notConfigured = page.getByText(
    /not configured|Setup a .*integration first/i
  );
  if (await notConfigured.first().isVisible().catch(() => false)) {
    throw new Error(
      `Tool "${actionId}" is not configured. Create its connection + provider first (/connections).`
    );
  }
}

/** A connection with the given display name exists (optionally Running). */
export async function requireConnection(
  page: Page,
  name: string,
  opts: { running?: boolean } = {}
): Promise<void> {
  await page.goto("/connections");
  // The connection rows render after an async fetch, so wait for the row rather
  // than reading visibility on the bare load (isVisible() doesn't auto-retry).
  const row = page.locator("div", { hasText: name }).first();
  if (
    !(await row
      .waitFor({ state: "visible", timeout: 15_000 })
      .then(() => true)
      .catch(() => false))
  ) {
    throw new Error(`Connection "${name}" not found on /connections. Create it first.`);
  }
  if (
    opts.running &&
    !(await row
      .getByText(/running/i)
      .first()
      .waitFor({ state: "visible", timeout: 15_000 })
      .then(() => true)
      .catch(() => false))
  ) {
    throw new Error(`Connection "${name}" exists but is not Running. Start it first.`);
  }
}

/** The telemetry dashboard is installed/reachable (used as the inbound signal). */
export async function requireTelemetry(page: Page): Promise<void> {
  const res = await page.goto("/plugins/telemetry/telemetry");
  const ok =
    res &&
    res.status() < 400 &&
    (await page
      .getByRole("heading", { name: "Telemetry", level: 1 })
      .isVisible()
      .catch(() => false));
  if (!ok) {
    throw new Error(
      "Telemetry dashboard not reachable. The whatsapp/telegram tests use it as the inbound-message signal — install the telemetry plugin or swap the observable."
    );
  }
}

/** A plugin frontend route renders (route mounted, bundle loads). */
export async function requireRoute(
  page: Page,
  url: string,
  marker: () => Promise<boolean>
): Promise<void> {
  const res = await page.goto(url);
  if (!res || res.status() >= 400 || !(await marker())) {
    throw new Error(`Route ${url} did not render. Is the plugin installed?`);
  }
}

/** Soft variant for the readiness report: records pass/fail without aborting. */
export async function check(
  label: string,
  fn: () => Promise<void>
): Promise<void> {
  try {
    await fn();
    // eslint-disable-next-line no-console
    console.log(`  PASS  ${label}`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.log(`  FAIL  ${label}\n        ${(err as Error).message}`);
    expect.soft(false, `${label}: ${(err as Error).message}`).toBe(true);
  }
}
