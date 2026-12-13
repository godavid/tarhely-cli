import { Writable } from "node:stream";
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { EXIT_CODES } from "../src/errors.js";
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

describe("loginToKau", () => {
  it("accepts a short but decodable seed: only an undecodable seed is stopped before the portal", async () => {
    const calls: string[] = [];
    const page = {
      goto: async (url: string) => {
        calls.push(url);
        throw new Error("stop here");
      }
    } as unknown as Page;
    await expect(
      loginToKau(
        page,
        { targetUrl: "https://tarhely.gov.hu", username: "u", password: "p", totpSeed: "GEZDGNBV" },
        () => {}
      )
    ).rejects.toThrow("stop here");
    expect(calls).toEqual(["https://tarhely.gov.hu"]);
  });

  it("rejects a malformed TOTP seed before the portal is contacted", async () => {
    const calls: string[] = [];
    const page = {
      goto: async (url: string) => {
        calls.push(url);
      }
    } as unknown as Page;
    await expect(
      loginToKau(
        page,
        { targetUrl: "https://tarhely.gov.hu", username: "u", password: "p", totpSeed: "0189" },
        () => {}
      )
    ).rejects.toMatchObject({ code: EXIT_CODES.loginFailed });
    expect(calls).toEqual([]);
  });
});
