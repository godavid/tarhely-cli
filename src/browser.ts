// Böngésző-indítás a KAÜ-belépéshez.
//
// A hálózat allowlistes: csak a KAÜ- és a tárhely-domainek felé mehet kérés,
// minden mást a böngésző elutasít. Ha a runner egyszer rossz oldalra
// navigálna, a belépő akkor sem jut ki máshová.

import { existsSync } from "node:fs";

import { type Browser, type BrowserContext, chromium, type Page } from "playwright";

import { EXIT_CODES, TarhelyError } from "./errors.js";
import { chromiumInstallCommand, invocationPrefix } from "./invocation.js";

export const ALLOWED_HOSTS = [
  "kau.gov.hu",
  "*.kau.gov.hu",
  "idp.gov.hu",
  "tarhely.gov.hu",
  "*.tarhely.gov.hu"
] as const;

export function isAllowedHost(host: string, allowed: readonly string[] = ALLOWED_HOSTS): boolean {
  return allowed.some((pattern) =>
    pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) : host === pattern
  );
}

/**
 * Chromium-kapcsoló: a névfeloldó a listán kívüli hosztra `~NOTFOUND`-ot ad. Ami a névfeloldón át
 * kapcsolódik (kérés, WebSocket, átirányítás célja, munkaszál és Service Worker kérése,
 * IP-literál, a proxy címe), az a listán kívüli célt nem éri el. Ez a hálózat alsó rétege; a
 * `context.route` és társai a szebb hibát és a második védelmet adják. A WebRTC UDP-je nem megy
 * a névfeloldón: azt nem ez, hanem a `launchBrowser` külön kapcsolója zárja. Lefedés:
 * `test/browser-live.test.ts`. Az `ALLOWED_HOSTS`-ból képződik, hogy egyetlen lista legyen.
 */
export function hostResolverRules(allowed: readonly string[] = ALLOWED_HOSTS): string {
  return ["MAP * ~NOTFOUND", ...allowed.map((pattern) => `EXCLUDE ${pattern}`)].join(", ");
}

export interface BrowserSession {
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly page: Page;
  close(): Promise<void>;
}

export interface LaunchOptions {
  readonly headed?: boolean;
}

export function isChromiumInstalled(): boolean {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

export async function launchBrowser(options: LaunchOptions = {}): Promise<BrowserSession> {
  if (!isChromiumInstalled()) {
    throw new TarhelyError(
      EXIT_CODES.unknown,
      "Nincs telepített Chromium a Playwright alatt.",
      `Futtasd: ${chromiumInstallCommand()} (az \`${invocationPrefix()} init\` is megteszi).`
    );
  }
  const browser = await chromium.launch({
    headless: options.headed !== true,
    args: [
      "--disable-dev-shm-usage",
      `--host-resolver-rules=${hostResolverRules()}`,
      // A WebRTC (STUN/TURN) UDP-forgalma IP-címre megy névfeloldás nélkül, a szabály nem fogja.
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"
    ]
  });
  const context = await browser.newContext({
    locale: "hu-HU",
    viewport: { width: 1600, height: 1000 },
    // A Service Worker kérései megkerülik a `context.route`-ot, ezért nem engedjük regisztrálni.
    serviceWorkers: "block"
  });
  // INVARIANT: a böngésző csak az `ALLOWED_HOSTS` hostjaira mehet. A záró réteg a Chromium
  // névfeloldója (`--host-resolver-rules`, fent): a Playwright-szűrők (`context.route` a
  // kérésekre, `context.routeWebSocket` a WebSocketre, `serviceWorkers: "block"`) megkerülhetők
  // egy engedélyezett originen futó scriptből (pl. worker), illetve a Service Worker tiltása
  // csak injektált script; a névfeloldás nem kerülhető meg. Ez az egyetlen hely, ahol böngésző-hálózati szűrő él.
  // Lásd AGENTS.md, Invariánsok, „Hálózat”.
  await context.route("**/*", (route) => {
    const host = new URL(route.request().url()).hostname;
    if (isAllowedHost(host)) {
      return route.continue();
    }
    return route.abort("blockedbyclient");
  });
  // A WebSocket-kapcsolatot a `context.route` nem látja. Az engedélyezett hostra a hívás
  // átmegy a szerverig (a handler nélkül a Playwright nem kapcsolna), a többit lezárjuk.
  await context.routeWebSocket(/.*/, (ws) => {
    if (isAllowedHost(new URL(ws.url()).hostname)) {
      ws.connectToServer();
      return;
    }
    ws.close({ code: 1008, reason: "blockedbyclient" });
  });
  const page = await context.newPage();
  return {
    browser,
    context,
    page,
    async close() {
      await browser.close().catch(() => {});
    }
  };
}
