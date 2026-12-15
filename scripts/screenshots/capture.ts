/**
 * Captures the README screenshots from the dashboard running on recorded demo data.
 *
 *   TRACELYTH_FIXTURES=1 bun run --cwd apps/web dev     # in one terminal
 *   bun scripts/screenshots/capture.ts                   # in another
 *
 * The fixtures are API responses recorded from a CI run of the real server with the demo agent
 * in scripted mode (see apps/web/fixtures/README.md), so the pages show real output with its
 * "Scripted (synthetic)" labels. The hand-written AI write-up sample is never captured.
 */
import { chromium } from "@playwright/test";

const base = process.env.TL_BASE_URL ?? "http://localhost:5173";
const out = new URL("../../docs/images/", import.meta.url).pathname;
const project = "e03011f5-9425-411f-b123-a78c67524018";
const injectionTrace = "03ce3c52cf2da6c69b4c673ce6ed5583";
const blockedSpan = "d8b28fe27fce4440";
const incident = "55d807ba-f7ce-4bae-87bb-1508889cd67a";

const shots: { file: string; path: string; ready: string }[] = [
  { file: "traces.png", path: `/p/${project}/traces`, ready: "1 blocked" },
  {
    file: "trace-blocked-step.png",
    path: `/p/${project}/traces/${injectionTrace}?span=${blockedSpan}`,
    ready: "was blocked by policy",
  },
  { file: "incident.png", path: `/p/${project}/incidents/${incident}`, ready: "Fact sheet" },
];

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
});
page.on("pageerror", (error) => {
  throw error;
});
for (const shot of shots) {
  await page.goto(base + shot.path);
  await page.getByText(shot.ready).first().waitFor();
  // Runs in the page, where `document` exists; a string keeps the DOM types out of this file.
  await page.evaluate("document.fonts.ready");
  await page.screenshot({ path: out + shot.file });
  console.log(`saved docs/images/${shot.file}`);
}
await browser.close();
