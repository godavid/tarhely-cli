import { Writable } from "node:stream";
import type { Page } from "playwright";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT_CODES, type TarhelyError, withNetworkHint } from "../src/errors.js";
import { fillSecret, loginToKau } from "../src/kau/login.js";
import { createReporter } from "../src/report.js";

const SECRET = "pelda-jelszo-123456";

function memory() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    }
  });
  return {
    stream,
    get output() {
      return chunks.join("");
    }
  };
}

describe("fillSecret", () => {
  // A Playwright a hibaüzenet hívásnaplójába a kitöltött értéket is beleírja.
  const failingPage = {
    fill: async (_selector: string, value: string) => {
      throw new Error(`locator.fill: Timeout 30000ms exceeded.\nCall log:\n  - fill("${value}")`);
    }
  } as unknown as Page;

  it("turns a failing fill into a fixed portal error without the value", async () => {
    await expect(fillSecret(failingPage, "#password", SECRET)).rejects.toMatchObject({
      code: EXIT_CODES.portalChanged,
      capturable: false
    });
    await fillSecret(failingPage, "#password", SECRET).catch((error: Error) => {
      expect(error.message).not.toContain(SECRET);
    });
  });

  it("keeps the secret out of the reporter output in text and JSON mode", async () => {
    for (const json of [false, true]) {
      const stdout = memory();
      const stderr = memory();
      const reporter = createReporter({
        json,
        debugDir: null,
        stdout: stdout.stream,
        stderr: stderr.stream
      });
      const error = await fillSecret(failingPage, "#password", SECRET).catch((e: unknown) => e);
      reporter.fail(error);
      expect(stdout.output + stderr.output).not.toContain(SECRET);
      expect(stdout.output + stderr.output).not.toContain("fill(");
    }
  });
});

const TARGET = "https://tarhely.gov.hu";
const FORM_URL = "https://kau.gov.hu/proxy/login?SAMLRequest=pelda-lekerdezes";
/** A 30 másodperces TOTP-ablak eleje, így a kód előtt alapból nincs várakozás. */
const WINDOW_START = Date.UTC(2026, 0, 1, 12, 0, 0);

interface FakeOptions {
  /** Ennyi első lapnyitás ad üres KAÜ-lapot (választó nélkül). */
  readonly blankLoads?: number;
  /** Egy lapnyitás ideje a vezérelt órán. */
  readonly gotoMs?: number;
  /** Ennyivel később ér véget a szünet a kért időhöz képest. */
  readonly pauseExtraMs?: number;
  /** A lapnyitás ezzel a hibával bukik. */
  readonly gotoError?: string;
  /** Melyik mező kitöltése bukjon el. */
  readonly failingFill?: string;
  /** A portál a belépő elküldése után melyik lépésnél ragadjon. */
  readonly rejects?: "password" | "code";
  /** A KAÜ-gomb után nem jelenik meg a belépőűrlap. */
  readonly noForm?: boolean;
  /** A meg nem jelenő űrlap hibaszövege. */
  readonly formError?: string;
  /** A belépés előtti lap címe (alapból a KAÜ). */
  readonly formUrl?: string;
}

function fakePage(options: FakeOptions = {}) {
  const gotos: string[] = [];
  const fills: string[] = [];
  const pauses: number[] = [];
  let submits = 0;
  let current = "about:blank";
  const blank = () => gotos.length <= (options.blankLoads ?? 0);
  const attached = async () => {
    if (blank()) {
      throw new Error("locator.waitFor: Timeout exceeded");
    }
  };
  const locator = (found: boolean) => {
    const self = {
      count: async () => (found ? 1 : 0),
      first: () => self,
      waitFor: attached,
      isVisible: async () => true,
      getAttribute: async () => null,
      dispatchEvent: async () => {},
      click: async () => {}
    };
    return self;
  };
  const page = {
    goto: async (url: string) => {
      gotos.push(url);
      vi.setSystemTime(Date.now() + (options.gotoMs ?? 0));
      if (options.gotoError !== undefined) {
        throw new Error(options.gotoError);
      }
      current = options.formUrl ?? FORM_URL;
    },
    waitForTimeout: async (ms: number) => {
      pauses.push(ms);
      vi.setSystemTime(Date.now() + ms + (ms === 5000 ? (options.pauseExtraMs ?? 0) : 0));
    },
    waitForURL: async () => {},
    waitForLoadState: async () => {},
    waitForFunction: async () => {},
    url: () => current,
    locator: (selector: string) => locator(selector !== "#dropdown-control-id"),
    getByRole: (_role: string, { name }: { name: string | RegExp }) => {
      if (name === "Bejelentkezés") {
        return {
          click: async () => {
            submits += 1;
            if (submits === 2 && options.rejects === undefined) {
              current = `${TARGET}/postafiok?munkamenet=pelda-lekerdezes`;
            }
          }
        };
      }
      return locator(typeof name === "string" && name.startsWith("Ügyfélkapu+"));
    },
    waitForSelector: async (selector: string) => {
      if (selector === "#name" && options.noForm) {
        throw new Error(options.formError ?? "page.waitForSelector: Timeout exceeded");
      }
      if (selector === "#identifier" && options.rejects === "password") {
        throw new Error("page.waitForSelector: Timeout exceeded");
      }
    },
    fill: async (selector: string) => {
      fills.push(selector);
      if (selector === options.failingFill) {
        throw new Error("locator.fill: Timeout exceeded");
      }
    }
  } as unknown as Page;
  return { page, gotos, fills, pauses };
}

interface Step {
  readonly name: string;
  readonly detail: string;
}

function login(page: Page, totpSeed = "GEZDGNBV") {
  const steps: Step[] = [];
  const done = loginToKau(
    page,
    { targetUrl: TARGET, username: "pelda-felhasznalo", password: SECRET, totpSeed },
    (name, _ok, detail) => steps.push({ name, detail: detail ?? "" })
  );
  return { done, steps };
}

async function failureOf(done: Promise<void>): Promise<Error> {
  return done.then(
    () => {
      throw new Error("a belépésnek el kellett volna buknia");
    },
    (error: Error) => error
  );
}

describe("loginToKau", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(WINDOW_START);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("accepts a short but decodable seed: only an undecodable seed is stopped before the portal", async () => {
    const { page, gotos } = fakePage({ gotoError: "stop here" });
    await expect(login(page).done).rejects.toThrow("stop here");
    expect(gotos).toEqual([TARGET, TARGET, TARGET]);
  });

  it("rejects a malformed TOTP seed before the portal is contacted", async () => {
    const { page, gotos } = fakePage();
    await expect(login(page, "0189").done).rejects.toMatchObject({ code: EXIT_CODES.loginFailed });
    expect(gotos).toEqual([]);
  });

  it("opens the target again after a blank KAÜ page and logs in", async () => {
    const { page, gotos, fills } = fakePage({ blankLoads: 1 });
    await login(page).done;
    expect({ opened: gotos.length, fills }).toEqual({
      opened: 2,
      fills: ["#name", "#password", "#identifier"]
    });
  });

  it("stops after three blank pages with a capturable portal error and no filled field", async () => {
    const { page, gotos, fills } = fakePage({ blankLoads: Number.POSITIVE_INFINITY });
    const error = await failureOf(login(page).done);
    expect({ error, opened: gotos.length, fills }).toMatchObject({
      error: { code: EXIT_CODES.portalChanged, capturable: true },
      opened: 3,
      fills: []
    });
    expect(error.message).toContain("a KAÜ-választó nem töltött be");
    expect((error as TarhelyError).hint).toContain("Próbáld újra később");
  });

  it("retries when the login form never appears, then fails as a capturable portal error", async () => {
    const { page, gotos, fills } = fakePage({ noForm: true });
    const error = await failureOf(login(page).done);
    expect({ error, opened: gotos.length, fills }).toMatchObject({
      error: { code: EXIT_CODES.portalChanged, capturable: true },
      opened: 3,
      fills: []
    });
  });

  it("logs the reason of a failed attempt once", async () => {
    const { page } = fakePage({ noForm: true, formError: "element is not visible" });
    const { done, steps } = login(page);
    await failureOf(done);
    const retry = steps.find((entry) => entry.name === "kau-ujraproba");
    expect(retry?.detail.match(/element is not visible/g)).toHaveLength(1);
  });

  it("does not take a target address in the query for a successful login", async () => {
    const { page } = fakePage({
      rejects: "code",
      formUrl: `https://kau.gov.hu/proxy/otp?RelayState=${TARGET}`
    });
    await expect(login(page).done).rejects.toMatchObject({ code: EXIT_CODES.loginFailed });
  });

  it.each([
    ["the username fill fails", { failingFill: "#name" }],
    ["the password fill fails", { failingFill: "#password" }],
    ["the password is rejected", { rejects: "password" }],
    ["the code fill fails", { failingFill: "#identifier" }],
    ["the code is rejected", { rejects: "code" }]
  ] as const)("never opens the target again once %s", async (_label, options) => {
    const { page, gotos } = fakePage(options);
    const error = await failureOf(login(page).done);
    expect({ error, opened: gotos.length }).toMatchObject({
      error: { capturable: false },
      opened: 1
    });
  });

  // Egy kísérlet: a lapnyitás + 3 s. 83 + 3 s még a 90 s-os korláton belül van, de az 5 s-os
  // szünettel már nincs; 81 + 3 + 5 s belefér.
  it.each([
    [83_000, 1],
    [81_000, 2]
  ])(
    "counts the pause into the time limit: a %i ms load allows %i openings",
    async (gotoMs, opened) => {
      const { page, gotos, pauses } = fakePage({ blankLoads: Number.POSITIVE_INFINITY, gotoMs });
      await failureOf(login(page).done);
      expect(gotos).toHaveLength(opened);
      expect(pauses.filter((ms) => ms === 5000)).toHaveLength(opened - 1);
    }
  );

  it("stops after the pause when the pause runs past the time limit", async () => {
    const { page, gotos, pauses } = fakePage({
      blankLoads: Number.POSITIVE_INFINITY,
      gotoMs: 81_000,
      pauseExtraMs: 1_500
    });
    await failureOf(login(page).done);
    expect(gotos).toHaveLength(1);
    expect(pauses.filter((ms) => ms === 5000)).toHaveLength(1);
  });

  it("keeps URL queries out of the retry log and the thrown error", async () => {
    const { page } = fakePage({
      gotoError: `page.goto: net::ERR_CONNECTION_CLOSED at ${FORM_URL}\nCall log:\n  - navigating to "${FORM_URL}"`
    });
    const { done, steps } = login(page);
    const error = await failureOf(done);
    const output = JSON.stringify([error.message, steps]);
    expect(output).toContain("https://kau.gov.hu/proxy/login");
    expect(output).not.toContain("pelda-lekerdezes");
  });

  it("keeps the network error code in the thrown error, so the proxy hint still applies", async () => {
    const { page } = fakePage({
      gotoError: `page.goto: net::ERR_PROXY_CONNECTION_FAILED at ${TARGET}/\nCall log:\n  - navigating to "${TARGET}/"`
    });
    const error = withNetworkHint(await failureOf(login(page).done));
    expect((error as TarhelyError).hint).toContain("csak proxyn át");
  });

  it("keeps the inert reason from the call log in the thrown error", async () => {
    const { page } = fakePage({
      gotoError: "locator.click: Timeout 8000ms exceeded.\nCall log:\n  - element is inert"
    });
    const error = await failureOf(login(page).done);
    expect(error.message).toContain("element is inert");
  });

  it("logs the reached page without its query", async () => {
    const { page } = fakePage();
    const { done, steps } = login(page);
    await done;
    expect(steps.at(-1)).toEqual({ name: "logged-in", detail: "tarhely.gov.hu/postafiok" });
  });

  it.each([
    [7, [8_000]],
    [8, []]
  ])("with %i seconds left in the TOTP window waits %j before the code", async (left, waits) => {
    // A kód előtti fix szünetek (3000 + 1200 + 1200 ms) után ennyi marad az ablakból.
    vi.setSystemTime(WINDOW_START + (30 - left) * 1000 - 5_400);
    const { page, pauses } = fakePage();
    await login(page).done;
    expect(pauses.filter((ms) => ![3000, 1200, 2000].includes(ms))).toEqual(waits);
  });
});
