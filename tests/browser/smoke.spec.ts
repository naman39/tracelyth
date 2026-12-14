/**
 * One user journey through the real dashboard, served by the real server, over the synthetic
 * demo data: log in, investigate the blocked run and its incident, create and revoke an API
 * key, switch a policy's mode and back, log out. Fails on any uncaught page error or any
 * Content Security Policy violation.
 */
import { expect, type Page, test } from "@playwright/test";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const email = required("DEMO_EMAIL");
const password = required("DEMO_PASSWORD");
const projectId = required("PROJECT_ID");

function watchForProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`uncaught: ${error.message}`));
  page.on("console", (message) => {
    if (/content security policy|refused to (load|execute|apply|connect)/i.test(message.text())) {
      problems.push(`CSP: ${message.text()}`);
    }
  });
  return problems;
}

test("a user investigates the blocked run, then manages keys and policies", async ({ page }) => {
  const problems = watchForProblems(page);

  // Signed out: any page sends you to log in.
  await page.goto(`/p/${projectId}/traces`);
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${projectId}/traces$`));

  // Trace list: the normal run and the injection run, one blocked call.
  await expect(page.getByRole("heading", { name: "Traces" })).toBeVisible();
  const blockedRow = page.getByRole("row").filter({ hasText: "1 blocked" });
  await expect(blockedRow).toHaveCount(1);
  await expect(page.getByText("Scripted (synthetic)").first()).toBeVisible();
  await blockedRow.getByRole("link", { name: "research-agent" }).click();

  // Trace page: the incident band, the blocked step, and keyboard replay.
  await expect(page.getByText('Tool "read_internal_document" was blocked')).toBeVisible();
  // The tool name also appears in the incident band, so match the step by its accessible name.
  await expect(
    page.getByRole("button", { name: "Tool call, blocked read_internal_document" }),
  ).toHaveCount(1);
  // The run's first step starts selected; each arrow press moves one step.
  await page.getByRole("heading", { level: 1, name: "research-agent" }).click();
  const position = page.getByText(/^Step \d+ of \d+$/);
  await page.keyboard.press("ArrowRight");
  await expect(position).toBeVisible();
  const first = Number((await position.textContent())?.match(/^Step (\d+)/)?.[1]);
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveText(new RegExp(`^Step ${first + 1} of \\d+$`));
  await page.keyboard.press("Escape");

  // Incident page: the fact sheet's labelled statements, and write-ups off on this server.
  await page.getByRole("link", { name: "Open incident" }).click();
  await expect(page.getByRole("heading", { name: "Fact sheet" })).toBeVisible();
  await expect(page.getByText("Blocked (reported by SDK)")).toBeVisible();
  await expect(page.getByText("Policy violation")).toBeVisible();
  await expect(page.getByText("AI write-ups aren't set up on this server.")).toBeVisible();

  // API keys: create one (shown once), dismiss it, then revoke it after confirming.
  await page
    .getByRole("navigation", { name: "Sections" })
    .getByRole("link", { name: "API keys" })
    .click();
  await page.getByLabel("Key name").fill("browser-smoke");
  await page.getByRole("button", { name: "Create key" }).click();
  await expect(page.getByLabel("New API key")).toHaveValue(/^tlk_[A-Za-z0-9]{8}_/);
  await page.getByRole("button", { name: "I've saved it" }).click();
  await expect(page.getByLabel("New API key")).toHaveCount(0);
  const keyRow = page.getByRole("row").filter({ hasText: "browser-smoke" });
  await keyRow.getByRole("button", { name: "Revoke", exact: true }).click();
  await keyRow.getByRole("button", { name: "Revoke key" }).click();
  await expect(keyRow).toContainText("Revoked");

  // Policies: switch the memo policy to flag-only, check it persisted, and switch it back.
  await page
    .getByRole("navigation", { name: "Sections" })
    .getByRole("link", { name: "Policies" })
    .click();
  const policy = () => page.getByRole("listitem").filter({ hasText: "no-internal-documents" });
  await expect(policy().getByRole("button", { name: "Block", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await policy().getByRole("button", { name: "Flag only" }).click();
  await expect(policy().getByRole("button", { name: "Flag only" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.reload();
  await expect(policy().getByRole("button", { name: "Flag only" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await policy().getByRole("button", { name: "Block", exact: true }).click();
  await expect(policy().getByRole("button", { name: "Block", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Log out: the session is gone, so the dashboard sends you back to log in.
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto(`/p/${projectId}/traces`);
  await expect(page).toHaveURL(/\/login$/);

  expect(problems).toEqual([]);
});
