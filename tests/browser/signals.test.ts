import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Route } from "playwright";
import { startFixture, type RunningFixture } from "../../fixture/server";
import { apiErrorIn, SignalCollector } from "../../src/browser/signals";
import type { Signal } from "../../src/types";

let fx: RunningFixture;
let browser: Browser;
beforeAll(async () => {
  fx = await startFixture();
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  await fx.close();
});

it("captures navigation 404s against the requested page", async () => {
  const page = await browser.newPage();
  const signals = new SignalCollector(page);
  await page.goto(`${fx.url}/docs`);
  const drained = signals.drain();
  expect(drained).toContainEqual(expect.objectContaining({ kind: "http_error", status: 404, url: `${fx.url}/docs` }));
  const miss = drained.find((s) => s.kind === "http_error");
  // Timed, so a failure can be matched against what a sandbox blocked meanwhile.
  expect(miss?.kind === "http_error" && miss.startedAt! <= miss.at!).toBe(true);
  expect(signals.drain()).toEqual([]);
});

it("captures uncaught page errors", async () => {
  const page = await browser.newPage();
  const signals = new SignalCollector(page);
  await page.goto(`${fx.url}/pricing`);
  await page.getByRole("button", { name: "Choose Studio" }).click();
  await page.waitForTimeout(200);
  expect(signals.drain()).toContainEqual(
    expect.objectContaining({ kind: "page_error", message: expect.stringContaining("startCheckout") }),
  );
});

it("answers browser dialogs with OK, like a person would, and records what they said", async () => {
  const page = await browser.newPage();
  const signals = new SignalCollector(page);
  await page.setContent(`<button onclick="document.body.dataset.answer = String(confirm('Import this CV?'))">Upload</button>`);
  await page.getByRole("button", { name: "Upload" }).click();
  expect(await page.evaluate(() => document.body.dataset.answer)).toBe("true");
  expect(signals.drain()).toContainEqual(expect.objectContaining({ kind: "dialog", dialogType: "confirm", message: "Import this CV?" }));
});

it("hears the error in a reply that says 200 OK but has no result, and not in one with a result (2026-11-04)", async () => {
  const page = await browser.newPage();
  const signals = new SignalCollector(page);
  await page.goto(`${fx.url}/dashboard`);
  const graphql = (body: unknown) => (r: Route) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/no-result", graphql({ data: null, errors: [{ message: "User does not have access to this workspace" }] }));
  await page.route("**/api/partial", graphql({ data: { name: "Acme" }, errors: [{ message: "Field secret is restricted" }] }));
  await page.route("**/api/not-json", (r) => r.fulfill({ status: 200, contentType: "text/plain", body: '{"data":null,"errors":[{"message":"x"}]}' }));
  await page.evaluate(() => Promise.all(["no-result", "partial", "not-json"].map((p) => fetch(`/api/${p}`).then((r) => r.text()))));
  const seen: Signal[] = [];
  await expect.poll(() => (seen.push(...signals.drain()), seen.some((s) => s.kind === "api_error"))).toBe(true);
  await signals.settle();
  seen.push(...signals.drain());
  expect(seen.filter((s) => s.kind === "api_error")).toEqual([
    { kind: "api_error", message: "User does not have access to this workspace", requestUrl: `${fx.url}/api/no-result`, url: `${fx.url}/dashboard` },
  ]);
});

it("reads the message of a GraphQL error, and nothing from a reply that is not an error", () => {
  expect(apiErrorIn('{"data":null,"errors":[{"message":"  Too   many\\nrequests "}]}')).toBe("Too many requests");
  expect(apiErrorIn('{"data":{"a":1},"errors":[{"message":"partial"}]}')).toBeUndefined();
  expect(apiErrorIn('{"errors":[]}')).toBeUndefined();
  expect(apiErrorIn('{"errors":[{"code":"X"}]}')).toBeUndefined();
  expect(apiErrorIn("not json")).toBeUndefined();
});

it("keeps the start of a server error's response, which can say why it failed", async () => {
  const page = await browser.newPage();
  const signals = new SignalCollector(page);
  await page.goto(`${fx.url}/dashboard`);
  await page.evaluate(() => fetch("/api/invite", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
  const seen: Signal[] = [];
  const serverError = () => seen.find((s) => s.kind === "http_error" && s.status === 500);
  await expect.poll(() => (seen.push(...signals.drain()), serverError())).toBeDefined();
  const error = serverError();
  // The response is read after the signal is recorded; it lands on the same signal.
  await expect.poll(() => (error?.kind === "http_error" ? error.body : undefined)).toBe('{"error":"internal"}');
});

it("waits for a server error's response before the step is stored (2026-10-17)", async () => {
  const page = await browser.newPage();
  const signals = new SignalCollector(page);
  await page.goto(`${fx.url}/dashboard`);
  const response = page.waitForResponse((r) => r.url().endsWith("/api/invite"));
  await page.evaluate(() => fetch("/api/invite", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
  await response;
  await signals.settle();
  const error = signals.drain().find((s) => s.kind === "http_error");
  expect(error?.kind === "http_error" ? error.body : undefined).toBe('{"error":"internal"}');
});

it("does not read the response of an error below 500", async () => {
  const page = await browser.newPage();
  const signals = new SignalCollector(page);
  await page.goto(`${fx.url}/docs`);
  await page.waitForTimeout(100);
  const miss = signals.drain().find((s) => s.kind === "http_error");
  expect(miss && "body" in miss ? miss.body : undefined).toBeUndefined();
});

it("notices a file the page hands over, since the page itself often doesn't change", async () => {
  const page = await browser.newPage();
  const signals = new SignalCollector(page);
  await page.goto(`${fx.url}/reports`);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Generate weekly brief" }).click();
  await download;
  expect(signals.drain()).toContainEqual(expect.objectContaining({ kind: "download", filename: "weekly-brief.txt" }));
});

describe("answers that come in parts, or stay open by design", () => {
  // /stream answers at once and adds a word every half second; /listen answers at once and stays
  // open; /poll and /save never answer.
  let server: Server;
  let url: string;
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/stream") {
        res.writeHead(200, { "content-type": "text/plain" });
        let n = 0;
        const more = setInterval(() => (n < 13 ? res.write(`word${n++} `) : (clearInterval(more), res.end("END"))), 500);
      } else if (req.url === "/listen?reply") setTimeout(() => res.writeHead(200, { "content-type": "text/plain" }).end("3 orders"), 1_500);
      else if (req.url === "/listen") res.writeHead(200, { "content-type": "text/plain" }).write("[]");
      else if (req.url === "/late") setTimeout(() => res.writeHead(200, { "content-type": "text/plain" }).end("ok"), 5_300);
      else if (req.url === "/") res.writeHead(200, { "content-type": "text/html" }).end(`<title>Chat</title><h1>Chat</h1><p id="m"></p>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const open = async () => {
    const page = await browser.newPage();
    const signals = new SignalCollector(page);
    await page.goto(url);
    signals.timePages(false);
    signals.mark();
    return { page, signals };
  };
  const slow = (signals: SignalCollector) => signals.drain().filter((s) => s.kind === "slow_load");
  const STREAM = `void fetch('/stream').then(async (r) => { const d = new TextDecoder(); for await (const c of r.body) document.getElementById('m').textContent += d.decode(c); })`;

  it("lets a streamed reply finish, every time, and doesn't call it slow", async () => {
    const { page, signals } = await open();
    for (let i = 0; i < 2; i++) {
      await page.evaluate("document.getElementById('m').textContent = ''");
      signals.mark();
      await page.evaluate(STREAM);
      await signals.answers();
      expect(await page.textContent("#m")).toContain("END");
    }
    expect(slow(signals)).toEqual([]);
    await page.close();
  }, 60_000);

  it("goes on soon when a connection answered and stays open on a page that is ready", async () => {
    const { page, signals } = await open();
    await page.evaluate("void fetch('/listen')");
    const start = Date.now();
    await signals.answers();
    expect(Date.now() - start).toBeLessThan(8_000);
    expect(slow(signals)).toEqual([]);
    await page.close();
  }, 60_000);

  it("reports a request that never answers only where the page shows it is waiting", async () => {
    const ready = await open();
    const saving = await open();
    await ready.page.evaluate("void fetch('/poll')");
    await saving.page.evaluate("void fetch('/save'); document.getElementById('m').textContent = 'Saving…'");
    await Promise.all([ready.signals.answers(), saving.signals.answers()]);
    expect(slow(ready.signals)).toEqual([]);
    expect(slow(saving.signals)).toMatchObject([{ finished: false, request: `${url}/save` }]);
    await ready.page.close();
    await saving.page.close();
  }, 60_000);

  it("still times an answer that is slow to begin", async () => {
    const { page, signals } = await open();
    await page.evaluate("void fetch('/late')");
    await signals.answers();
    expect(slow(signals)).toMatchObject([{ finished: true, request: `${url}/late` }]);
    await page.close();
  }, 60_000);

  it("waits for a page whose words keep changing beside an open connection no longer than for an answer, and once (15 s)", async () => {
    const { page, signals } = await open();
    await page.evaluate("let n = 0; void setInterval(() => (document.getElementById('m').textContent = 'x'.repeat(n++ % 7)), 900)");
    const took = [];
    for (let i = 0; i < 2; i++) {
      signals.mark();
      await page.evaluate("void fetch('/listen')");
      const start = Date.now();
      await signals.answers();
      took.push(Date.now() - start);
    }
    expect(took[0]).toBeLessThan(17_000);
    expect(took[1]).toBeLessThan(1_000);
    // What a press asks of the same address later is still waited for.
    signals.mark();
    await page.evaluate("void fetch('/listen?reply').then((r) => r.text()).then((t) => (document.title = t))");
    await signals.answers();
    expect(await page.title()).toBe("3 orders");
    await page.close();
  }, 90_000);

  it("takes a spinner that turns for waiting, and not a file uploader or a bar that says how far a person is", async () => {
    const pages = await Promise.all([open(), open(), open(), open(), open()]);
    const bodies = [
      `<style>@keyframes turn { to { transform: rotate(360deg) } }</style><div class="btn-spinner" style="animation: turn 1s linear infinite"></div>`,
      `<div class="file-uploader">Drop files here</div><div class="downloader">Files</div>`,
      `<div role="progressbar" aria-valuenow="2" aria-valuemax="4">Step 2 of 4</div>`,
      `<style>@keyframes blink { to { opacity: 0.2 } }</style><div class="ant-spin-nested-loading"><b style="display: inline-block; animation: blink 1s infinite">o</b> Live</div>`,
      `<svg class="spinner" width="40" height="40"><circle cx="20" cy="20" r="9"><animateTransform attributeName="transform" type="rotate" from="0 20 20" to="360 20 20" dur="1s" repeatCount="indefinite"/></circle></svg>`,
    ];
    await Promise.all(pages.map(({ page }, i) => page.evaluate((html) => { document.body.innerHTML = html; void fetch("/poll"); }, bodies[i])));
    await Promise.all(pages.map(({ signals }) => signals.answers()));
    expect(pages.map(({ signals }) => slow(signals).length)).toEqual([1, 0, 0, 0, 1]);
    await Promise.all(pages.map(({ page }) => page.close()));
  }, 60_000);
});
