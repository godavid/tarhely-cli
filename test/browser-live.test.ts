// Élő Chromium-próba: a hálózati allowlist engedélyezett és tiltott célokra, átirányításra,
// munkaszálra, Service Workerre, WebRTC-re, proxyra és a névfeloldó-szabály illeszkedésére.
// Chromium nélkül kimarad; a `REQUIRE_CHROMIUM=1` (a CI külön lépése) mellett inkább elbukik.
// Csak loopback szervereket ér el: a `launchBrowser` névfeloldó-szabályában az engedélyezett nevek
// helyi HTTPS-szerverre fordulnak (`MAP`), a rendszer-proxy pedig ki van kapcsolva, így valódi
// portál-név sosem oldódik fel.
//
// A Chromium Local Network Access tiltása a nyilvános originről loopbackre egyébként magától
// zárna, és a próba üresen zöld lenne: ezért a tesztek kikapcsolják (kontroll: szabály nélkül kijut).

import { execFileSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  ALLOWED_HOSTS,
  hostResolverRules,
  isChromiumInstalled,
  launchBrowser
} from "../src/browser.js";

const NO_LNA = "--disable-features=LocalNetworkAccessChecks";
// Egy rendszer-proxy a valódi portálnevet maga oldaná fel, a helyi `MAP` szabálytól függetlenül.
// A `--no-proxy-server` nem elég: a Playwright headless binárisa (`chromium-headless-shell`) nem ismeri.
const NO_PROXY = "--proxy-server=direct://";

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

function record(server: Server, hits: string[]): void {
  server.on("upgrade", (request, socket) => {
    hits.push(`WS ${request.url}`);
    socket.destroy();
  });
  server.on("connect", (request, socket) => {
    hits.push(`CONNECT ${request.url}`);
    socket.destroy();
  });
}

async function listen(server: Server, hits: string[]): Promise<Listener> {
  record(server, hits);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    hits,
    port: (server.address() as AddressInfo).port,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
  };
}

/** Csak tesztből hívható: a szerver a teszt végén akkor is leáll, ha a böngésző el sem indult. */
async function startListener(): Promise<Listener> {
  const hits: string[] = [];
  const listener = await listen(
    createServer((request, response) => {
      hits.push(`HTTP ${request.url}`);
      response.end("x");
    }),
    hits
  );
  onTestFinished(() => listener.stop());
  return listener;
}

/** Futásonként generált, egynapos, önaláírt tanúsítvány; a fájljai hibánál sem maradnak meg. */
function createCertificate(): { key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), "tarhely-cli-tls-"));
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");
  try {
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"],
        ...["-subj", "/CN=localhost", "-keyout", keyPath, "-out", certPath]
      ],
      { stdio: "ignore" }
    );
    return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Az engedélyezett hostok helyi megfelelője, HTTPS-sel.
 * A `/redirect?to=…` átirányít, a `/sw.js?t=…` olyan Service Workert ad, amely lekéri a `t` célt,
 * majd a `/sw-ran` útvonallal jelzi, hogy lefutott.
 */
function startAllowedServer(): Promise<Listener> {
  const hits: string[] = [];
  const server = createTlsServer(createCertificate(), (request, response) => {
    const url = new URL(request.url ?? "/", "https://localhost");
    hits.push(`HTTP ${url.pathname}`);
    if (url.pathname === "/redirect") {
      response.writeHead(302, { location: url.searchParams.get("to") ?? "/" });
      response.end();
      return;
    }
    if (url.pathname === "/sw.js") {
      const target = JSON.stringify(url.searchParams.get("t"));
      response.setHeader("content-type", "text/javascript");
      response.end(
        `self.oninstall = (event) => event.waitUntil(fetch(${target}, { mode: "no-cors" })
          .catch(() => {}).then(() => fetch("/sw-ran")));`
      );
      return;
    }
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><title>x</title>");
  });
  return listen(server, hits);
}

/** Csak `MAP` az engedélyezett nevekre, tiltás nélkül: a kontrollok alapja. */
function localMaps(port: number): string[] {
  return ALLOWED_HOSTS.map((host) => `MAP ${host} 127.0.0.1:${port}`);
}

/** Csak tesztből hívható, mint a `startListener`. */
async function startUdpListener(): Promise<Pick<Listener, "hits" | "port">> {
  const hits: string[] = [];
  const socket = createSocket("udp4");
  socket.on("message", () => hits.push("UDP"));
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => socket.close(() => resolve())));
  return { hits, port: socket.address().port };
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

async function registerServiceWorker(page: Page, script: string): Promise<void> {
  await page.evaluate(
    (url) => ServiceWorkerContainer.prototype.register.call(navigator.serviceWorker, url),
    script
  );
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

// A CI élő lépése (`REQUIRE_CHROMIUM=1`) mellett a hiányzó Chromium hiba, nem kihagyás.
const SKIPPED = process.env.REQUIRE_CHROMIUM !== "1" && !isChromiumInstalled();

describe.skipIf(SKIPPED)("browser network allowlist in a live Chromium", () => {
  let allowed: Listener;

  beforeAll(async () => {
    allowed = await startAllowedServer();
    return () => allowed.stop();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A kontroll-böngésző: a valódi nevek itt is a helyi szerverre fordulnak, tiltás nincs. */
  function launchUnguarded(): Promise<Browser> {
    return chromium.launch({
      args: [
        NO_LNA,
        NO_PROXY,
        "--ignore-certificate-errors",
        `--host-resolver-rules=${localMaps(allowed.port).join(", ")}`
      ]
    });
  }

  /**
   * A `launchBrowser` indítása, próbabeli eltérésekkel: a névfeloldó-szabály `EXCLUDE` tagjai
   * helyett az engedélyezett nevek a helyi szerverre fordulnak (a `MAP * ~NOTFOUND` marad), a
   * helyi tanúsítvány elfogadott, a Local Network Access és a rendszer-proxy ki van kapcsolva.
   */
  function serveAllowlistLocally(): void {
    const production = `--host-resolver-rules=${hostResolverRules()}`;
    const local = `--host-resolver-rules=${[...localMaps(allowed.port), "MAP * ~NOTFOUND"].join(", ")}`;
    const launch = chromium.launch.bind(chromium);
    vi.spyOn(chromium, "launch").mockImplementation((options) => {
      const args = options?.args ?? [];
      // Ismeretlen szabállyal nem indulunk: az a valódi portált érhetné el.
      if (!args.includes(production)) {
        throw new Error("a launchBrowser névfeloldó-szabálya megváltozott");
      }
      return launch({
        ...options,
        args: [
          ...args.map((arg) => (arg === production ? local : arg)),
          "--ignore-certificate-errors",
          NO_LNA,
          NO_PROXY
        ]
      });
    });
  }

  it("control: without the resolver rule a worker reaches a non-allowlisted host over WebSocket and HTTP", async () => {
    const listener = await startListener();
    const browser = await launchUnguarded();
    try {
      const context = await browser.newContext();
      await runWorker(context, listener.port);
      expect(listener.hits).toContain("WS /worker-ws");
      expect(listener.hits).toContain("HTTP /worker-fetch");
    } finally {
      await browser.close();
    }
  }, 40_000);

  it("keeps a worker's WebSocket and fetch away from non-allowlisted hosts", async () => {
    serveAllowlistLocally();
    const listener = await startListener();
    const session = await launchBrowser();
    try {
      await runWorker(session.context, listener.port);
      expect(listener.hits).toEqual([]);
    } finally {
      await session.close();
    }
  }, 40_000);

  it("control: without the WebRTC policy ICE sends UDP to a non-allowlisted address", async () => {
    const udp = await startUdpListener();
    const browser = await launchUnguarded();
    try {
      await runWebRtc(await browser.newContext(), udp.port);
      expect(udp.hits.length).toBeGreaterThan(0);
    } finally {
      await browser.close();
    }
  }, 40_000);

  it("keeps WebRTC UDP away from non-allowlisted addresses", async () => {
    serveAllowlistLocally();
    const udp = await startUdpListener();
    const session = await launchBrowser();
    try {
      await runWebRtc(session.context, udp.port);
      expect(udp.hits).toEqual([]);
    } finally {
      await session.close();
    }
  }, 40_000);

  it("lets allowlisted hosts through: requests, a redirect between them and a WebSocket", async () => {
    serveAllowlistLocally();
    allowed.hits.length = 0;
    const session = await launchBrowser();
    try {
      const to = encodeURIComponent("https://kau.gov.hu/landing");
      await session.page.goto(`https://tarhely.gov.hu/redirect?to=${to}`);
      expect(session.page.url()).toBe("https://kau.gov.hu/landing");
      for (const host of ["idp.gov.hu", "a.kau.gov.hu", "a.tarhely.gov.hu"]) {
        await session.page.goto(`https://${host}/${host}`);
      }
      await session.page.evaluate(() => {
        new WebSocket("wss://tarhely.gov.hu/socket");
      });
      await vi.waitFor(() => expect(allowed.hits).toContain("WS /socket"), { timeout: 5000 });
      expect(allowed.hits).toEqual(
        expect.arrayContaining([
          "HTTP /redirect",
          "HTTP /landing",
          "HTTP /idp.gov.hu",
          "HTTP /a.kau.gov.hu",
          "HTTP /a.tarhely.gov.hu"
        ])
      );
    } finally {
      await session.close();
    }
  }, 40_000);

  it("control: without the catch-all resolver rule a redirect and a Service Worker get out", async () => {
    const listener = await startListener();
    const browser = await launchUnguarded();
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      const to = encodeURIComponent(`http://127.0.0.1:${listener.port}/redirected`);
      await page.goto(`https://tarhely.gov.hu/redirect?to=${to}`);
      await page.goto("https://tarhely.gov.hu/");
      const target = encodeURIComponent(`http://127.0.0.1:${listener.port}/from-sw`);
      await registerServiceWorker(page, `/sw.js?t=${target}`);
      await vi.waitFor(() => expect(listener.hits).toContain("HTTP /from-sw"), {
        timeout: 10_000
      });
      expect(listener.hits).toContain("HTTP /redirected");
    } finally {
      await browser.close();
    }
  }, 40_000);

  it("keeps redirects, page requests and page WebSockets away from non-allowlisted hosts", async () => {
    serveAllowlistLocally();
    const listener = await startListener();
    const session = await launchBrowser();
    try {
      // Az átirányítás célját a `context.route` nem látja: a névfeloldó zárja.
      for (const host of ["127.0.0.1", "blocked.localhost"]) {
        const to = encodeURIComponent(`http://${host}:${listener.port}/redirected`);
        const tab = await session.context.newPage();
        await expect(tab.goto(`https://tarhely.gov.hu/redirect?to=${to}`)).rejects.toThrow(
          "ERR_NAME_NOT_RESOLVED"
        );
      }
      const page = await session.context.newPage();
      await expect(page.goto(`http://127.0.0.1:${listener.port}/direct`)).rejects.toThrow(
        "ERR_BLOCKED_BY_CLIENT"
      );
      // A blokkolt lap még a hibaoldalára navigálhat: a WebSocket-próba új lapot kap.
      const socketTab = await session.context.newPage();
      await socketTab.goto("https://tarhely.gov.hu/");
      const code = await socketTab.evaluate(
        (url) =>
          new Promise<number>((resolve) => {
            new WebSocket(url).onclose = (event) => resolve(event.code);
          }),
        `ws://127.0.0.1:${listener.port}/page-ws`
      );
      expect(code).toBe(1008);
      expect(listener.hits).toEqual([]);
    } finally {
      await session.close();
    }
  }, 40_000);

  it("blocks a Service Worker registration, also through the prototype; without the block only the resolver rule holds", async () => {
    serveAllowlistLocally();
    allowed.hits.length = 0;
    const listener = await startListener();
    const session = await launchBrowser();
    try {
      await session.page.goto("https://tarhely.gov.hu/");
      await session.page.evaluate(() => {
        // Saját útvonal: a lenti, tiltás nélküli regisztráció kérésétől megkülönböztethető.
        void navigator.serviceWorker.register("/sw-plain.js");
      });
      // A Playwright 1.66.1 tiltása a prototípus metódusát is lefedi (1.63.0-ban az megkerülte).
      await registerServiceWorker(session.page, "/sw-plain.js");
      await session.page.waitForTimeout(1000);
      // Ugyanaz a böngésző, tiltás és `context.route` nélkül: a worker elindul.
      const context = await session.browser.newContext();
      const page = await context.newPage();
      await page.goto("https://tarhely.gov.hu/");
      const target = encodeURIComponent(`http://127.0.0.1:${listener.port}/from-sw`);
      await registerServiceWorker(page, `/sw.js?t=${target}`);
      await vi.waitFor(() => expect(allowed.hits).toContain("HTTP /sw-ran"), { timeout: 10_000 });
      // A teszt végén nézzük, így a késve érkező sima regisztráció is elbuktatja.
      expect(allowed.hits).not.toContain("HTTP /sw-plain.js");
      expect(listener.hits).toEqual([]);
    } finally {
      await session.close();
    }
  }, 40_000);

  it("does not connect to an HTTP proxy given by address (with a control that does)", async () => {
    // Csak `.invalid` nevek: proxy nélkül sem érhetnek el semmit.
    const proxy = await startListener();
    const visit = async (rules: string[]): Promise<void> => {
      const browser = await chromium.launch({
        args: [`--proxy-server=http://127.0.0.1:${proxy.port}`, ...rules]
      });
      try {
        const page = await browser.newPage();
        await page.goto("http://allowed.invalid/via-proxy", { timeout: 5000 }).catch(() => {});
      } finally {
        await browser.close();
      }
    };
    await visit([]);
    expect(proxy.hits).toContain("HTTP http://allowed.invalid/via-proxy");
    proxy.hits.length = 0;
    await visit([`--host-resolver-rules=${hostResolverRules(["allowed.invalid"])}`]);
    expect(proxy.hits).toEqual([]);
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
    }
  }, 60_000);
});
