import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXIT_CODES, portalChangedError, TarhelyError } from "../src/errors.js";
import { createReporter, type Reporter } from "../src/report.js";

function createMemoryStream() {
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

describe("createReporter - JSON mode", () => {
  it("writes a single JSON line to stdout on finish", () => {
    const stdout = createMemoryStream();
    const reporter = createReporter({ json: true, debugDir: null, stdout: stdout.stream });
    reporter.finish({ count: 5 });
    expect(JSON.parse(stdout.output)).toEqual({
      ok: true,
      code: EXIT_CODES.ok,
      count: 5,
      steps: []
    });
  });

  it("returns the exit code from finish", () => {
    const stdout = createMemoryStream();
    const reporter = createReporter({ json: true, debugDir: null, stdout: stdout.stream });
    expect(reporter.finish({}, EXIT_CODES.partial)).toBe(EXIT_CODES.partial);
  });

  it("sets ok to false in JSON when finish is called with a non-zero code", () => {
    const stdout = createMemoryStream();
    const reporter = createReporter({ json: true, debugDir: null, stdout: stdout.stream });
    reporter.finish({}, EXIT_CODES.partial);
    expect(JSON.parse(stdout.output).ok).toBe(false);
  });

  it("writes error details to stdout on fail with TarhelyError", () => {
    const stdout = createMemoryStream();
    const reporter = createReporter({ json: true, debugDir: null, stdout: stdout.stream });
    reporter.fail(
      new TarhelyError(
        EXIT_CODES.loginFailed,
        "Hibás jelszó vagy felhasználónév",
        "Futtasd újra az init parancsot"
      )
    );
    expect(JSON.parse(stdout.output)).toEqual({
      ok: false,
      code: EXIT_CODES.loginFailed,
      error: "Hibás jelszó vagy felhasználónév",
      hint: "Futtasd újra az init parancsot",
      steps: []
    });
  });

  it("returns error exit code on fail with TarhelyError", () => {
    const stdout = createMemoryStream();
    const reporter = createReporter({ json: true, debugDir: null, stdout: stdout.stream });
    expect(reporter.fail(new TarhelyError(EXIT_CODES.noCredentials, "Nincs belépő"))).toBe(
      EXIT_CODES.noCredentials
    );
  });

  it("maps generic Error to unknown exit code and null hint in JSON", () => {
    const stdout = createMemoryStream();
    const reporter = createReporter({ json: true, debugDir: null, stdout: stdout.stream });
    reporter.fail(new Error("Váratlan hiba"));
    expect(JSON.parse(stdout.output)).toEqual({
      ok: false,
      code: EXIT_CODES.unknown,
      error: "Váratlan hiba",
      hint: null,
      steps: []
    });
  });

  it("does not write info messages to stderr in JSON mode", () => {
    const stderr = createMemoryStream();
    const reporter = createReporter({ json: true, debugDir: null, stderr: stderr.stream });
    reporter.info("Tájékoztató üzenet");
    expect(stderr.output).toBe("");
  });

  it("does not write step logs to stderr in JSON mode", () => {
    const stderr = createMemoryStream();
    const reporter = createReporter({ json: true, debugDir: null, stderr: stderr.stream });
    reporter.step("bejelentkezes", true, "sikeres");
    expect(stderr.output).toBe("");
  });
});

describe("createReporter - Human mode", () => {
  it("writes info messages to stderr with a newline", () => {
    const stderr = createMemoryStream();
    const reporter = createReporter({ json: false, debugDir: null, stderr: stderr.stream });
    reporter.info("Tájékoztató üzenet");
    expect(stderr.output).toBe("Tájékoztató üzenet\n");
  });

  it("does not write info messages to stdout in human mode", () => {
    const stdout = createMemoryStream();
    const stderr = createMemoryStream();
    const reporter = createReporter({
      json: false,
      debugDir: null,
      stdout: stdout.stream,
      stderr: stderr.stream
    });
    reporter.info("Tájékoztató üzenet");
    expect(stdout.output).toBe("");
  });

  it("writes successful step to stderr with dot marker", () => {
    const stderr = createMemoryStream();
    const reporter = createReporter({ json: false, debugDir: null, stderr: stderr.stream });
    reporter.step("letoltes", true, "10 db");
    expect(stderr.output).toBe("· letoltes — 10 db\n");
  });

  it("writes failed step to stderr with cross marker and without detail", () => {
    const stderr = createMemoryStream();
    const reporter = createReporter({ json: false, debugDir: null, stderr: stderr.stream });
    reporter.step("kapcsolodas", false);
    expect(stderr.output).toBe("✗ kapcsolodas\n");
  });

  it("writes error message and hint to stderr on fail", () => {
    const stderr = createMemoryStream();
    const reporter = createReporter({ json: false, debugDir: null, stderr: stderr.stream });
    reporter.fail(new TarhelyError(EXIT_CODES.noCredentials, "Nincs belépő", "Futtasd: init"));
    expect(stderr.output).toBe("Hiba: Nincs belépő\nTanács: Futtasd: init\n");
  });

  it("records step history in steps property", () => {
    const reporter = createReporter({ json: true, debugDir: null });
    reporter.step("lepes-1", true, "reszlet");
    expect(reporter.steps[0]).toMatchObject({
      step: "lepes-1",
      ok: true,
      detail: "reszlet"
    });
  });
});

describe("createReporter - debug capture", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "tarhely-report-"));
    dirs.push(dir);
    return dir;
  }

  const fakePage = {
    screenshot: async () => Buffer.from("png-bytes"),
    locator: () => ({ ariaSnapshot: async () => "- document" })
  } as unknown as Parameters<Reporter["capture"]>[0];

  it("refuses a debug dir inside a non-ignored git work tree", async () => {
    const repo = tempDir();
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const debugDir = join(repo, "debug");
    const reporter = createReporter({ json: true, debugDir });
    await reporter.capture(fakePage, "error");
    expect(() => statSync(debugDir)).toThrow();
    expect(reporter.steps.at(-1)).toMatchObject({ step: "debug:error", ok: false });
  });

  it.skipIf(process.platform === "win32")(
    "writes debug captures with 0o600 in a 0o700 directory",
    async () => {
      const debugDir = join(tempDir(), "debug");
      const reporter = createReporter({ json: true, debugDir });
      await reporter.capture(fakePage, "error");
      expect(reporter.steps.at(-1)).toMatchObject({ step: "debug:error", ok: true });
      expect(statSync(debugDir).mode & 0o777).toBe(0o700);
      expect(statSync(join(debugDir, "error.png")).mode & 0o777).toBe(0o600);
      expect(statSync(join(debugDir, "error.aria.yaml")).mode & 0o777).toBe(0o600);
    }
  );

  it.each([true, false])("warns and skips a shared debug dir (json=%s)", async (json) => {
    const debugDir = tempDir();
    chmodSync(debugDir, 0o755);
    const mode = statSync(debugDir).mode;
    const stdout = createMemoryStream();
    const stderr = createMemoryStream();
    const reporter = createReporter({
      json,
      debugDir,
      stdout: stdout.stream,
      stderr: stderr.stream
    });
    const screenshot = vi.spyOn(fakePage, "screenshot");
    await reporter.capture(fakePage, "error");
    expect(screenshot).not.toHaveBeenCalled();
    expect(readdirSync(debugDir)).toEqual([]);
    expect(statSync(debugDir).mode).toBe(mode);
    const failure = portalChangedError("próba");
    expect(reporter.fail(failure)).toBe(EXIT_CODES.portalChanged);
    if (json) {
      expect(stderr.output).toBe("");
      expect(JSON.parse(stdout.output)).toMatchObject({
        error: failure.message,
        steps: [{ step: "debug:error", ok: false, detail: expect.stringContaining("--debug-dir") }]
      });
    } else {
      expect(stderr.output).toContain("--debug-dir");
      expect(stderr.output).toContain(failure.message);
    }
  });

  it.runIf(process.platform === "darwin")(
    "rejects an ACL grant even when a 0700 directory has extended attributes",
    async () => {
      const debugDir = tempDir();
      execFileSync("/usr/bin/xattr", ["-w", "org.test.synthetic", "x", debugDir]);
      execFileSync("/bin/chmod", ["+a", "everyone allow list,search", debugDir]);
      expect(statSync(debugDir).mode & 0o777).toBe(0o700);
      const reporter = createReporter({ json: true, debugDir });
      const screenshot = vi.spyOn(fakePage, "screenshot");
      await reporter.capture(fakePage, "error");
      expect(screenshot).not.toHaveBeenCalled();
      expect(readdirSync(debugDir)).toEqual([]);
      expect(reporter.steps.at(-1)).toMatchObject({ step: "debug:error", ok: false });
    }
  );

  it.runIf(process.platform === "darwin")("replaces a capture without its old ACL", async () => {
    const debugDir = tempDir();
    const file = join(debugDir, "error.png");
    writeFileSync(file, "old", { mode: 0o600 });
    execFileSync("/bin/chmod", ["+a", "everyone allow read", file]);
    const reporter = createReporter({ json: true, debugDir });
    await reporter.capture(fakePage, "error");
    expect(readFileSync(file, "utf8")).toBe("png-bytes");
    expect(execFileSync("/bin/ls", ["-den", file], { encoding: "utf8" })).not.toContain(" allow ");
  });

  it.skipIf(process.platform === "win32")(
    "never writes through an existing capture symlink",
    async () => {
      const debugDir = tempDir();
      const target = join(tempDir(), "target");
      writeFileSync(target, "old");
      symlinkSync(target, join(debugDir, "error.png"));
      const reporter = createReporter({ json: true, debugDir });
      await reporter.capture(fakePage, "error");
      expect(readFileSync(target, "utf8")).toBe("old");
    }
  );

  it.skipIf(process.platform === "win32")(
    "keeps a private debug dir and tightens an existing capture file",
    async () => {
      const debugDir = tempDir();
      chmodSync(debugDir, 0o700);
      const reporter = createReporter({ json: true, debugDir });
      writeFileSync(join(debugDir, "error.png"), "old", { mode: 0o644 });
      await reporter.capture(fakePage, "error");
      expect(reporter.steps.at(-1)).toMatchObject({ step: "debug:error", ok: true });
      expect(statSync(debugDir).mode & 0o777).toBe(0o700);
      expect(statSync(join(debugDir, "error.png")).mode & 0o777).toBe(0o600);
      expect(statSync(join(debugDir, "error.aria.yaml")).mode & 0o777).toBe(0o600);
    }
  );

  it("does not suggest uploading a screenshot to a public issue", () => {
    const hint = portalChangedHint();
    expect(hint).not.toMatch(/képernyőképpel/);
    expect(hint).toMatch(/repón kívül/);
    expect(hint).toMatch(/kitakarva/);
  });
});

function portalChangedHint(): string {
  return portalChangedError("próba").hint ?? "";
}
