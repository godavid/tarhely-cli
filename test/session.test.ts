import { beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT_CODES, TarhelyError } from "../src/errors.js";
import type { Reporter } from "../src/report.js";
import { selectMailboxes, withSession } from "../src/session.js";
import type { CredentialStore } from "../src/store/credentials.js";
import type { MailboxRef } from "../src/tarhely/api.js";

const mocks = vi.hoisted(() => ({
  launchBrowser: vi.fn(),
  loginToKau: vi.fn(),
  attachApiListeners: vi.fn(),
  primeApiHeaders: vi.fn()
}));

vi.mock("../src/browser.js", () => ({ launchBrowser: mocks.launchBrowser }));
vi.mock("../src/kau/login.js", () => ({ loginToKau: mocks.loginToKau }));
vi.mock("../src/tarhely/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/tarhely/api.js")>()),
  attachApiListeners: mocks.attachApiListeners,
  primeApiHeaders: mocks.primeApiHeaders
}));

const sampleMailboxes: readonly MailboxRef[] = [
  {
    index: 0,
    name: "Személyes tárhely",
    slug: "szemelyes-tarhely",
    addressId: "addr-0"
  },
  {
    index: 1,
    name: "12345678 (Példa Kft.)",
    slug: "12345678-pelda-kft",
    addressId: "addr-1"
  },
  {
    index: 2,
    name: "87654321 (Másik Kft.)",
    slug: "87654321-masik-kft",
    addressId: "addr-2"
  }
];

describe("selectMailboxes", () => {
  it("returns all mailboxes when selector is all", () => {
    expect(selectMailboxes(sampleMailboxes, "all")).toEqual([...sampleMailboxes]);
  });

  it("selects the first mailbox with 1-based index 1", () => {
    expect(selectMailboxes(sampleMailboxes, "1")).toEqual([sampleMailboxes[0]]);
  });

  it("selects the second mailbox with 1-based index 2", () => {
    expect(selectMailboxes(sampleMailboxes, "2")).toEqual([sampleMailboxes[1]]);
  });

  it("returns empty array for 0 index", () => {
    expect(selectMailboxes(sampleMailboxes, "0")).toEqual([]);
  });

  it("returns empty array for out of bounds numeric index", () => {
    expect(selectMailboxes(sampleMailboxes, "99")).toEqual([]);
  });

  it("matches mailbox name case-insensitively", () => {
    expect(selectMailboxes(sampleMailboxes, "példa")).toEqual([sampleMailboxes[1]]);
  });

  it("matches mailbox by slug fragment", () => {
    expect(selectMailboxes(sampleMailboxes, "pelda-kft")).toEqual([sampleMailboxes[1]]);
  });

  it("matches mailbox by fragment containing letters and digits", () => {
    expect(selectMailboxes(sampleMailboxes, "12345678 (példa")).toEqual([sampleMailboxes[1]]);
  });

  it("returns empty array when selector matches nothing", () => {
    expect(selectMailboxes(sampleMailboxes, "nem-letezo")).toEqual([]);
  });
});

describe("withSession diagnostics", () => {
  const page = { name: "fake-page" };
  const close = vi.fn(async () => {});
  const capture = vi.fn(async () => {});
  const store = {
    require: () => ({ username: "pelda_user", password: "pelda_password", totpSeed: "GEZDGNBV" })
  } as unknown as CredentialStore;
  const reporter = { step: vi.fn(), capture } as unknown as Reporter;
  const options = { store, reporter, headed: false };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.launchBrowser.mockResolvedValue({ page, close });
    mocks.loginToKau.mockResolvedValue(undefined);
    mocks.attachApiListeners.mockReturnValue({ mailboxes: [] });
    mocks.primeApiHeaders.mockResolvedValue(undefined);
  });

  it("never captures when login fails after the secrets were typed", async () => {
    mocks.loginToKau.mockRejectedValue(
      new TarhelyError(EXIT_CODES.loginFailed, "Sikertelen belépés")
    );
    await expect(withSession(options, async () => "unreachable")).rejects.toThrow(
      "Sikertelen belépés"
    );
    expect(capture).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("points an env-based login failure at the env, not at init", async () => {
    mocks.loginToKau.mockRejectedValue(
      new TarhelyError(EXIT_CODES.loginFailed, "A belépés nem sikerült", "futtasd az init-et")
    );
    const envStore = { ...store, source: () => "env" } as unknown as CredentialStore;
    const error = await withSession({ ...options, store: envStore }, async () => "x").catch(
      (e: unknown) => e
    );
    expect(error).toMatchObject({
      code: EXIT_CODES.loginFailed,
      message: "A belépés nem sikerült"
    });
    expect((error as TarhelyError).hint).toContain("TARHELY_TOTP_SEED");
    expect((error as TarhelyError).hint).toContain("env");
  });

  it("keeps the init advice for a keyring-based login failure", async () => {
    mocks.loginToKau.mockRejectedValue(
      new TarhelyError(EXIT_CODES.loginFailed, "A belépés nem sikerült", "futtasd az init-et")
    );
    const keyringStore = { ...store, source: () => "keyring" } as unknown as CredentialStore;
    const error = await withSession({ ...options, store: keyringStore }, async () => "x").catch(
      (e: unknown) => e
    );
    expect((error as TarhelyError).hint).toBe("futtasd az init-et");
  });

  it("names the proxy limitation when the network fails before the login", async () => {
    mocks.loginToKau.mockRejectedValue(
      new Error("page.goto: net::ERR_PROXY_CONNECTION_FAILED at https://tarhely.gov.hu/")
    );
    const error = await withSession(options, async () => "x").catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: EXIT_CODES.unknown,
      message: "page.goto: net::ERR_PROXY_CONNECTION_FAILED at https://tarhely.gov.hu/",
      capturable: false
    });
    expect((error as TarhelyError).hint).toContain("csak proxyn át");
    expect((error as TarhelyError).hint).toContain("amelyet az eszköz nem enged");
    expect(capture).not.toHaveBeenCalled();
  });

  it("leaves a certificate failure before the login untouched", async () => {
    const failure = new Error(
      "page.goto: net::ERR_CERT_AUTHORITY_INVALID at https://tarhely.gov.hu/"
    );
    mocks.loginToKau.mockRejectedValue(failure);
    await expect(withSession(options, async () => "x")).rejects.toBe(failure);
  });

  it("leaves other pre-login failures and post-login network failures untouched", async () => {
    const other = new Error("page.goto: Timeout 60000ms exceeded");
    mocks.loginToKau.mockRejectedValueOnce(other);
    await expect(withSession(options, async () => "x")).rejects.toBe(other);
    const afterLogin = new Error("page.goto: net::ERR_CONNECTION_RESET");
    await expect(
      withSession(options, async () => {
        throw afterLogin;
      })
    ).rejects.toBe(afterLogin);
  });

  it("captures a capturable pre-secret failure", async () => {
    const failure = new TarhelyError(EXIT_CODES.portalChanged, "A KAÜ-gomb nem található");
    failure.capturable = true;
    mocks.loginToKau.mockRejectedValue(failure);
    await expect(withSession(options, async () => "unreachable")).rejects.toBe(failure);
    expect(capture).toHaveBeenCalledWith(page, "error");
  });

  it("captures a failure after a successful login", async () => {
    await expect(
      withSession(options, async () => {
        throw new Error("a portál nem válaszol");
      })
    ).rejects.toThrow("a portál nem válaszol");
    expect(capture).toHaveBeenCalledWith(page, "error");
  });
});
