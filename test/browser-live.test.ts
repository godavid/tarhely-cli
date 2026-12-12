// Élő Chromium-próba: a hálózati allowlist a worker és a Service Worker csatornáján is zár.
// Chromium nélkül (pl. a CI-ban, ahol a `pnpm install` nem tölti le) kimarad. A teszt
// kimenő hálózat nélkül fut: az oldalt a Playwright szolgálja ki, a "támadó" szerver loopbacken áll.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright";
import { describe, expect, it } from "vitest";
import { isChromiumInstalled, launchBrowser } from "../src/browser.js";

const WORKER = `
  const base = new URL(self.location.href);
  const target = (self.__TARGET__ = new URL(base.searchParams.get("t")));
  try { new WebSocket("ws://" + target.host + "/worker-ws"); } catch {}
  fetch(target.origin + "/worker-fetch", { mode: "no-cors" }).catch(() => {});
  setTimeout(() => postMessage("done"), 1500);
`;

const PAGE = "<!doctype html><title>x</title>";

async function startListener(): Promise<{ hits: string[]; port: number; stop(): Promise<void> }> {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(`HTTP ${request.url}`);
    response.end("x");
  });
  server.on("upgrade", (request, socket) => {
    hits.push(`WS ${request.url}`);
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    hits,
    port: (server.address() as AddressInfo).port,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

type FulfillRoute = {
  fulfill(options: { status: number; contentType: string; body: string }): unknown;
};

async function probeWorker(
  context: { route(url: string, handler: (route: FulfillRoute) => unknown): Promise<void> },
  page: {
    goto(url: string): Promise<unknown>;
    evaluate<T>(fn: (arg: string) => Promise<T>, arg: string): Promise<T>;
  },
  port: number
): Promise<void> {
  await context.route("https://tarhely.gov.hu/**", (route) => {
    const body = (route as unknown as { request(): { url(): string } })
      .request()
      .url()
      .includes("/w.js")
      ? WORKER
      : PAGE;
    return route.fulfill({
      status: 200,
      contentType: body === WORKER ? "text/javascript" : "text/html",
      body
    });
  });
  await page.goto("https://tarhely.gov.hu/");
  await page.evaluate(
    (target) =>
      new Promise<string>((resolve) => {
        const worker = new Worker(`/w.js?t=${encodeURIComponent(target)}`);
        worker.onmessage = () => resolve("done");
        setTimeout(() => resolve("timeout"), 4000);
      }),
    `http://127.0.0.1:${port}`
  );
}

describe.skipIf(!isChromiumInstalled())("browser network allowlist in a live Chromium", () => {
  it("lets a worker reach a non-allowlisted host without the resolver rule (control)", async () => {
    const listener = await startListener();
    const browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      await probeWorker(context as never, page as never, listener.port);
      expect(listener.hits.length).toBeGreaterThan(0);
    } finally {
      await browser.close();
      await listener.stop();
    }
  }, 30_000);

  it("keeps a worker's WebSocket and fetch away from non-allowlisted hosts", async () => {
    const listener = await startListener();
    const session = await launchBrowser();
    try {
      await probeWorker(session.context as never, session.page as never, listener.port);
      expect(listener.hits).toEqual([]);
    } finally {
      await session.close();
      await listener.stop();
    }
  }, 30_000);
});
