// Élő Chromium-próba: a hálózati allowlist a worker, a WebRTC és a névfeloldás szintjén is zár.
// Chromium nélkül (pl. a CI-ban, ahol a `pnpm install` nem tölti le) kimarad. A teszt
// kimenő hálózat nélkül fut: az oldalt a Playwright szolgálja ki, a "támadó" szerver loopbacken áll.
//
// A Chromium Local Network Access tiltása a nyilvános originről loopbackre egyébként magától
// zárna, és a próba üresen zöld lenne: ezért a tesztek kikapcsolják (kontroll: szabály nélkül kijut).

import { createSocket } from "node:dgram";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type Browser, chromium } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostResolverRules, isChromiumInstalled, launchBrowser } from "../src/browser.js";

const NO_LNA = "--disable-features=LocalNetworkAccessChecks";

const WORKER = `
  const target = new URL(new URL(self.location.href).searchParams.get("t"));
  try { new WebSocket("ws://" + target.host + "/worker-ws"); } catch {}
  fetch(target.origin + "/worker-fetch", { mode: "no-cors" }).catch(() => {});
  setTimeout(() => postMessage("done"), 1500);
`;

interface Listener {
  readonly hits: string[];
  readonly port: number;
  stop(): Promise<void>;
}

async function startListener(): Promise<Listener> {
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

async function startUdpListener(): Promise<Listener> {
  const hits: string[] = [];
  const socket = createSocket("udp4");
  socket.on("message", () => hits.push("UDP"));
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  return {
    hits,
    port: socket.address().port,
    stop: () => new Promise<void>((resolve) => socket.close(() => resolve()))
  };
}

type Ctx = Awaited<ReturnType<Browser["newContext"]>>;

async function serveAllowedOrigin(context: Ctx): Promise<void> {
  await context.route("https://tarhely.gov.hu/**", (route) => {
    const worker = route.request().url().includes("/w.js");
    return route.fulfill({
      status: 200,
      contentType: worker ? "text/javascript" : "text/html",
      body: worker ? WORKER : "<!doctype html><title>x</title>"
    });
  });
}

async function runWorker(context: Ctx, port: number): Promise<void> {
  await serveAllowedOrigin(context);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto("https://tarhely.gov.hu/");
  const outcome = await page.evaluate(
    (target) =>
      new Promise<string>((resolve) => {
        const worker = new Worker(`/w.js?t=${encodeURIComponent(target)}`);
        worker.onmessage = () => resolve("done");
        setTimeout(() => resolve("timeout"), 5000);
      }),
    `http://127.0.0.1:${port}`
  );
  expect(outcome).toBe("done");
}

async function runWebRtc(context: Ctx, port: number): Promise<void> {
  await serveAllowedOrigin(context);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto("https://tarhely.gov.hu/");
  await page.evaluate(async (stun) => {
    const peer = new RTCPeerConnection({ iceServers: [{ urls: stun }] });
    peer.createDataChannel("x");
    await peer.setLocalDescription(await peer.createOffer());
    await new Promise((resolve) => setTimeout(resolve, 2500));
    peer.close();
  }, `stun:127.0.0.1:${port}`);
}

describe.skipIf(!isChromiumInstalled())("browser network allowlist in a live Chromium", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function withoutLocalNetworkChecks(): void {
    const launch = chromium.launch.bind(chromium);
    vi.spyOn(chromium, "launch").mockImplementation((options) =>
      launch({ ...options, args: [...(options?.args ?? []), NO_LNA] })
    );
  }

  it("control: without the resolver rule a worker reaches a non-allowlisted host over WebSocket and HTTP", async () => {
    const listener = await startListener();
    const browser = await chromium.launch({ args: [NO_LNA] });
    try {
      const context = await browser.newContext();
      await runWorker(context, listener.port);
      expect(listener.hits).toContain("WS /worker-ws");
      expect(listener.hits).toContain("HTTP /worker-fetch");
    } finally {
      await browser.close();
      await listener.stop();
    }
  }, 40_000);

  it("keeps a worker's WebSocket and fetch away from non-allowlisted hosts", async () => {
    withoutLocalNetworkChecks();
    const listener = await startListener();
    const session = await launchBrowser();
    try {
      await runWorker(session.context, listener.port);
      expect(listener.hits).toEqual([]);
    } finally {
      await session.close();
      await listener.stop();
    }
  }, 40_000);

  it("control: without the WebRTC policy ICE sends UDP to a non-allowlisted address", async () => {
    const udp = await startUdpListener();
    const browser = await chromium.launch({ args: [NO_LNA] });
    try {
      await runWebRtc(await browser.newContext(), udp.port);
      expect(udp.hits.length).toBeGreaterThan(0);
    } finally {
      await browser.close();
      await udp.stop();
    }
  }, 40_000);

  it("keeps WebRTC UDP away from non-allowlisted addresses", async () => {
    withoutLocalNetworkChecks();
    const udp = await startUdpListener();
    const session = await launchBrowser();
    try {
      await runWebRtc(session.context, udp.port);
      expect(udp.hits).toEqual([]);
    } finally {
      await session.close();
      await udp.stop();
    }
  }, 40_000);

  it("resolves exactly the allowlisted names (EXCLUDE glob semantics, probed on *.localhost)", async () => {
    // A `*.localhost` nevek natívan loopbackre oldódnak, így a szabály hatása látszik.
    const listener = await startListener();
    const allowed = ["kau.localhost", "a.kau.localhost", "a.b.kau.localhost", "idp.localhost"];
    const blocked = ["evilkau.localhost", "sub.idp.localhost", "other.localhost", "127.0.0.1"];
    const browser = await chromium.launch({
      args: [
        `--host-resolver-rules=${hostResolverRules(["kau.localhost", "*.kau.localhost", "idp.localhost"])}`
      ]
    });
    try {
      const page = await (await browser.newContext()).newPage();
      for (const host of [...allowed, ...blocked]) {
        await page
          .goto(`http://${host}:${listener.port}/${host}`, { timeout: 5000 })
          .catch(() => {});
      }
      expect([...listener.hits].sort()).toEqual(allowed.map((host) => `HTTP /${host}`).sort());
    } finally {
      await browser.close();
      await listener.stop();
    }
  }, 60_000);
});
