import { afterEach, describe, expect, it, vi } from "vitest";
import { ALLOWED_HOSTS, hostResolverRules, isAllowedHost } from "../src/browser.js";

describe("ALLOWED_HOSTS", () => {
  it("contains official default domains and wildcards", () => {
    expect(ALLOWED_HOSTS).toEqual([
      "kau.gov.hu",
      "*.kau.gov.hu",
      "idp.gov.hu",
      "tarhely.gov.hu",
      "*.tarhely.gov.hu"
    ]);
  });
});

describe("hostResolverRules", () => {
  it("maps everything to NOTFOUND except the allowlisted hosts", () => {
    expect(hostResolverRules()).toBe(
      "MAP * ~NOTFOUND, EXCLUDE kau.gov.hu, EXCLUDE *.kau.gov.hu, EXCLUDE idp.gov.hu, EXCLUDE tarhely.gov.hu, EXCLUDE *.tarhely.gov.hu"
    );
  });

  it("follows a custom allowlist", () => {
    expect(hostResolverRules(["a.hu", "*.b.hu"])).toBe(
      "MAP * ~NOTFOUND, EXCLUDE a.hu, EXCLUDE *.b.hu"
    );
  });
});

describe("isAllowedHost", () => {
  it("allows kau.gov.hu by default", () => {
    expect(isAllowedHost("kau.gov.hu")).toBe(true);
  });

  it("allows subdomain of kau.gov.hu by wildcard", () => {
    expect(isAllowedHost("belepes.kau.gov.hu")).toBe(true);
  });

  it("allows idp.gov.hu by default", () => {
    expect(isAllowedHost("idp.gov.hu")).toBe(true);
  });

  it("allows tarhely.gov.hu by default", () => {
    expect(isAllowedHost("tarhely.gov.hu")).toBe(true);
  });

  it("allows subdomain of tarhely.gov.hu by wildcard", () => {
    expect(isAllowedHost("x.tarhely.gov.hu")).toBe(true);
  });

  it("allows nested subdomain of tarhely.gov.hu", () => {
    expect(isAllowedHost("sub.api.tarhely.gov.hu")).toBe(true);
  });

  it("rejects untrusted third-party domain", () => {
    expect(isAllowedHost("evil.com")).toBe(false);
  });

  it("rejects domain suffix spoofing", () => {
    expect(isAllowedHost("tarhely.gov.hu.evil.com")).toBe(false);
  });

  it("rejects prefix spoofing on domain name", () => {
    expect(isAllowedHost("not-tarhely.gov.hu")).toBe(false);
  });

  it("allows uppercase host because URL parsing normalizes it to lowercase", () => {
    const host = new URL("https://KAU.GOV.HU/").hostname;
    expect(host).toBe("kau.gov.hu");
    expect(isAllowedHost(host)).toBe(true);
  });

  it("rejects host with trailing dot", () => {
    expect(isAllowedHost("kau.gov.hu.")).toBe(false);
  });

  it("rejects Cyrillic homoglyph host and its punycode form", () => {
    // A második betű cirill á (U+0430), nem latin a.
    const homoglyph = "kаu.gov.hu";
    expect(isAllowedHost(homoglyph)).toBe(false);
    const punycode = new URL(`https://${homoglyph}/`).hostname;
    expect(punycode).toBe("xn--ku-7kc.gov.hu");
    expect(isAllowedHost(punycode)).toBe(false);
  });

  it("rejects host behind userinfo in URL", () => {
    const host = new URL("https://kau.gov.hu@evil.example/").hostname;
    expect(host).toBe("evil.example");
    expect(isAllowedHost(host)).toBe(false);
  });

  it("rejects IPv4 address host", () => {
    expect(isAllowedHost("192.0.2.1")).toBe(false);
  });

  it("rejects IPv6 address host", () => {
    expect(isAllowedHost("[::1]")).toBe(false);
    expect(isAllowedHost("::1")).toBe(false);
  });

  it("supports custom allowlist patterns", () => {
    expect(isAllowedHost("api.pelda.hu", ["*.pelda.hu"])).toBe(true);
  });
});

describe("launchBrowser network guard", () => {
  interface FakeRoute {
    request(): { url(): string };
    continue: ReturnType<typeof vi.fn>;
    abort: ReturnType<typeof vi.fn>;
  }
  interface FakeWebSocket {
    url(): string;
    connectToServer: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }

  async function launchWithFakes() {
    const calls = {
      launchOptions: undefined as { args?: string[] } | undefined,
      contextOptions: undefined as Record<string, unknown> | undefined,
      routeHandler: undefined as ((route: FakeRoute) => unknown) | undefined,
      wsHandler: undefined as ((ws: FakeWebSocket) => unknown) | undefined
    };
    const context = {
      route: vi.fn(async (_pattern: unknown, handler: (route: FakeRoute) => unknown) => {
        calls.routeHandler = handler;
      }),
      routeWebSocket: vi.fn(async (_pattern: unknown, handler: (ws: FakeWebSocket) => unknown) => {
        calls.wsHandler = handler;
      }),
      newPage: vi.fn(async () => ({}))
    };
    const browser = {
      newContext: vi.fn(async (options: Record<string, unknown>) => {
        calls.contextOptions = options;
        return context;
      }),
      close: vi.fn(async () => {})
    };
    vi.resetModules();
    vi.doMock("playwright", () => ({
      chromium: {
        executablePath: () => process.execPath,
        launch: vi.fn(async (options: { args?: string[] }) => {
          calls.launchOptions = options;
          return browser;
        })
      }
    }));
    const { launchBrowser } = await import("../src/browser.js");
    await launchBrowser();
    return { calls, context };
  }

  function fakeRoute(url: string): FakeRoute {
    return { request: () => ({ url: () => url }), continue: vi.fn(), abort: vi.fn() };
  }

  function fakeWebSocket(url: string): FakeWebSocket {
    return { url: () => url, connectToServer: vi.fn(), close: vi.fn() };
  }

  afterEach(() => {
    vi.doUnmock("playwright");
    vi.resetModules();
  });

  it("registers a route that aborts non-allowlisted hosts", async () => {
    const { calls, context } = await launchWithFakes();
    expect(context.route).toHaveBeenCalledTimes(1);
    const handler = calls.routeHandler;
    expect(handler).toBeDefined();
    const allowed = fakeRoute("https://tarhely.gov.hu/levelezes/");
    handler?.(allowed);
    expect(allowed.continue).toHaveBeenCalled();
    expect(allowed.abort).not.toHaveBeenCalled();
    for (const url of [
      "https://evil.example/x",
      "https://kau.gov.hu.evil.example/",
      "https://192.0.2.1/"
    ]) {
      const blocked = fakeRoute(url);
      handler?.(blocked);
      expect(blocked.abort, url).toHaveBeenCalledWith("blockedbyclient");
      expect(blocked.continue, url).not.toHaveBeenCalled();
    }
  });

  it("launches Chromium with a resolver rule that blocks every non-allowlisted host", async () => {
    const { calls } = await launchWithFakes();
    const rule = calls.launchOptions?.args?.find((arg) => arg.startsWith("--host-resolver-rules="));
    expect(rule).toBe(`--host-resolver-rules=${hostResolverRules()}`);
    expect(calls.launchOptions?.args).toContain(
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"
    );
  });

  it("blocks service workers", async () => {
    const { calls } = await launchWithFakes();
    expect(calls.contextOptions).toMatchObject({ serviceWorkers: "block" });
  });

  it("closes WebSocket connections to non-allowlisted hosts and proxies allowlisted ones", async () => {
    const { calls, context } = await launchWithFakes();
    expect(context.routeWebSocket).toHaveBeenCalledTimes(1);
    const handler = calls.wsHandler;
    expect(handler).toBeDefined();

    const allowed = fakeWebSocket("wss://tarhely.gov.hu/socket");
    handler?.(allowed);
    expect(allowed.connectToServer).toHaveBeenCalled();
    expect(allowed.close).not.toHaveBeenCalled();

    for (const url of [
      "wss://evil.example/socket",
      "ws://127.0.0.1:9229/",
      "wss://kau.gov.hu.evil.example/"
    ]) {
      const blocked = fakeWebSocket(url);
      handler?.(blocked);
      expect(blocked.close, url).toHaveBeenCalledWith(expect.objectContaining({ code: 1008 }));
      expect(blocked.connectToServer, url).not.toHaveBeenCalled();
    }
  });
});
