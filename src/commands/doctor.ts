// Környezet-ellenőrzés belépés nélkül: az agent ezzel dönti el, mi hiányzik.

import { isChromiumInstalled } from "../browser.js";
import { EXIT_CODES, type ExitCode, TarhelyError } from "../errors.js";
import { chromiumInstallCommand, invocationPrefix } from "../invocation.js";
import { isDecodableTotpSeed } from "../kau/totp.js";
import type { Reporter } from "../report.js";
import type { CredentialStore } from "../store/credentials.js";
import { TARHELY_URL } from "../tarhely/api.js";

export interface DoctorOptions {
  readonly store: CredentialStore;
  readonly reporter: Reporter;
  readonly fetchImpl?: typeof fetch;
  readonly nodeVersion?: string;
}

export interface DoctorCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** Támogatott Node: 20.x >= 20.16, 22.x >= 22.4, >= 23 (egyezik a package.json engines-szel). */
export function isSupportedNode(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major === 20) return minor >= 16;
  if (major === 22) return minor >= 4;
  return major >= 23;
}

export async function runDoctor(options: DoctorOptions): Promise<number> {
  const { reporter, store } = options;
  const checks: DoctorCheck[] = [];

  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const nodeOk = isSupportedNode(nodeVersion);
  checks.push({
    name: "node",
    ok: nodeOk,
    detail: nodeOk
      ? `v${nodeVersion}`
      : `v${nodeVersion} — támogatott Node: 20.16 vagy újabb 20.x, 22.4 vagy újabb 22.x, illetve 23 vagy újabb`
  });

  const chromium = isChromiumInstalled();
  checks.push({
    name: "chromium",
    ok: chromium,
    detail: chromium ? "telepítve" : `hiányzik — ${chromiumInstallCommand()}`
  });

  let credentialsOk = false;
  let seedInvalid = false;
  let credentialErrorCode: ExitCode | undefined;
  try {
    const credentials = store.load();
    credentialsOk = credentials !== null;
    seedInvalid = credentials !== null && !isDecodableTotpSeed(credentials.totpSeed);
    checks.push({
      name: "belepo",
      ok: credentialsOk && !seedInvalid,
      detail: seedInvalid
        ? `a TOTP-seed nem érvényes base32 kulcs (${store.source() === "env" ? "javítsd a TARHELY_TOTP_SEED env-változót" : `${invocationPrefix()} init újra rögzíti`})`
        : credentialsOk
          ? `rögzítve (${store.source() === "env" ? "env" : "kulcstartó"}, felhasználó: ${maskUsername(credentials?.username ?? "")})`
          : `nincs — ${invocationPrefix()} init (saját terminálban)`
    });
  } catch (error) {
    if (error instanceof TarhelyError) credentialErrorCode = error.code;
    checks.push({
      name: "belepo",
      ok: false,
      detail: error instanceof Error ? error.message : String(error)
    });
  }

  const network = await checkNetwork(options.fetchImpl ?? fetch);
  checks.push(network);

  for (const check of checks) {
    reporter.info(`${check.ok ? "✓" : "✗"} ${check.name}: ${check.detail}`);
  }

  const allOk = checks.every((check) => check.ok);
  const code = allOk
    ? EXIT_CODES.ok
    : seedInvalid
      ? EXIT_CODES.loginFailed
      : credentialsOk
        ? EXIT_CODES.unknown
        : EXIT_CODES.noCredentials;
  if (!allOk && !reporter.json) {
    reporter.info("\nVan javítanivaló, lásd a ✗ sorokat.");
  }
  return reporter.finish({ checks }, credentialErrorCode ?? code);
}

async function checkNetwork(fetchImpl: typeof fetch): Promise<DoctorCheck> {
  try {
    const response = await fetchImpl(TARHELY_URL, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000)
    });
    const ok = response.status > 0 && response.status < 500;
    return {
      name: "halozat",
      ok,
      detail: ok ? `${TARHELY_URL} elérhető (HTTP ${response.status})` : `HTTP ${response.status}`
    };
  } catch (error) {
    const message =
      error instanceof TarhelyError
        ? error.message
        : error instanceof Error
          ? error.message
          : String(error);
    return { name: "halozat", ok: false, detail: `${TARHELY_URL} nem érhető el: ${message}` };
  }
}

export function maskUsername(username: string): string {
  if (username.length <= 3) {
    return "***";
  }
  return `${username.slice(0, 2)}…${username.slice(-1)}`;
}
