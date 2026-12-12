import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isChromiumInstalled } from "../src/browser.js";
import { runDoctor } from "../src/commands/doctor.js";
import { loginFailedError, noCredentialsError, portalChangedError } from "../src/errors.js";
import { chromiumInstallCommand, invocationPrefix, playwrightCliPath } from "../src/invocation.js";

describe("invocationPrefix", () => {
  it("runs the actual binary with node", () => {
    expect(invocationPrefix("/opt/tarhely-cli/dist/cli.js")).toBe(
      "node /opt/tarhely-cli/dist/cli.js"
    );
  });

  it("quotes a path with spaces or shell characters", () => {
    expect(invocationPrefix("/Users/pelda user/tarhely-cli/dist/cli.js")).toBe(
      'node "/Users/pelda user/tarhely-cli/dist/cli.js"'
    );
    expect(invocationPrefix("/tmp/a$b/cli.js")).toBe('node "/tmp/a\\$b/cli.js"');
  });

  it("uses npx only when the binary runs from the npx cache", () => {
    expect(
      invocationPrefix("/home/pelda/.npm/_npx/0123abcd/node_modules/tarhely-cli/dist/cli.js")
    ).toBe("npx tarhely-cli");
    expect(invocationPrefix("/home/pelda/_npx-clone/dist/cli.js")).toBe(
      "node /home/pelda/_npx-clone/dist/cli.js"
    );
  });

  it("falls back to the checkout path when there is no entry file", () => {
    expect(invocationPrefix("")).toBe("node dist/cli.js");
  });
});

describe("chromiumInstallCommand", () => {
  it("points at the Playwright cli.js that ships with the package", () => {
    const cli = playwrightCliPath();
    expect(cli.replaceAll("\\", "/")).toMatch(/\/playwright\/cli\.js$/);
    expect(chromiumInstallCommand()).toContain("install chromium");
    expect(chromiumInstallCommand()).toContain(cli);
    expect(chromiumInstallCommand()).not.toContain("npx");
  });
});

describe("advice texts", () => {
  it("name the running binary in the error hints", () => {
    const prefix = invocationPrefix();
    expect(noCredentialsError().hint).toContain(`${prefix} init`);
    expect(loginFailedError("x").hint).toContain(`${prefix} init`);
    expect(portalChangedError("x").hint).not.toContain("npx tarhely-cli");
  });

  it("name the running binary in the doctor details", async () => {
    const lines: string[] = [];
    const reporter = {
      json: true,
      step: () => {},
      steps: [],
      info: (message: string) => lines.push(message),
      finish: (_result: unknown, code = 0) => code,
      fail: () => 1,
      capture: async () => {}
    };
    await runDoctor({
      reporter,
      store: { load: () => null, source: () => "keyring" },
      nodeVersion: "21.7.0",
      fetchImpl: async () => new Response("", { status: 200 })
    } as unknown as Parameters<typeof runDoctor>[0]);
    const text = lines.join("\n");
    expect(text).toContain(`${invocationPrefix()} init`);
    expect(text).toContain("támogatott Node: 20.16 vagy újabb 20.x, 22.4 vagy újabb 22.x");
    if (!isChromiumInstalled()) {
      expect(text).toContain(chromiumInstallCommand());
    }
    expect(text).not.toContain("npx");
  });
});

describe("no hard-wired npx command in the sources", () => {
  const srcDir = resolve(import.meta.dirname, "../src");
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts")) files.push(full);
    }
  };
  walk(srcDir);

  it("keeps `npx tarhely-cli` and `npx playwright` only in the prefix builder", () => {
    const hits = files
      .filter((file) => !file.endsWith("invocation.ts"))
      .filter((file) => /npx (tarhely-cli|playwright)/.test(readFileSync(file, "utf8")));
    expect(hits).toEqual([]);
  });
});
