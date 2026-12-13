import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "../src/commands/init.js";
import { EXIT_CODES } from "../src/errors.js";
import { createReporter } from "../src/report.js";
import { createCredentialStore, ENV_KEYS, type KeyringAdapter } from "../src/store/credentials.js";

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

function keyring(): KeyringAdapter & { saved: string | null } {
  const state = { saved: null as string | null };
  return {
    get saved() {
      return state.saved;
    },
    get: () => state.saved,
    set: (value) => {
      state.saved = value;
    },
    delete: () => true
  };
}

const originalTty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
function setTty(value: boolean): void {
  Object.defineProperty(process.stdin, "isTTY", { value, configurable: true });
}
afterEach(() => {
  if (originalTty) Object.defineProperty(process.stdin, "isTTY", originalTty);
  else Reflect.deleteProperty(process.stdin, "isTTY");
});

describe("runInit guards", () => {
  it("stops without a terminal instead of exiting 0 without saving", async () => {
    setTty(false);
    const err = memory();
    const store = keyring();
    const code = await runInit({
      store: createCredentialStore({}, store),
      reporter: createReporter({ json: false, debugDir: null, stderr: err.stream }),
      headed: false
    });
    expect(code).toBe(EXIT_CODES.unknown);
    expect(err.output).toContain("TTY");
    expect(store.saved).toBeNull();
  });

  it("stops when the env credentials would take precedence over the keyring", async () => {
    setTty(true);
    const err = memory();
    const env = {
      [ENV_KEYS.username]: "pelda_user",
      [ENV_KEYS.password]: "pelda_pw",
      [ENV_KEYS.totpSeed]: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    };
    const store = keyring();
    const code = await runInit({
      store: createCredentialStore(env, store),
      reporter: createReporter({ json: false, debugDir: null, stderr: err.stream }),
      headed: false
    });
    expect(code).toBe(EXIT_CODES.unknown);
    expect(err.output).toContain("megelőzik a kulcstartót");
    expect(err.output).not.toContain("pelda_pw");
    expect(store.saved).toBeNull();
  });

  it("reports an incomplete env instead of starting the prompts", async () => {
    setTty(true);
    const err = memory();
    const code = await runInit({
      store: createCredentialStore({ [ENV_KEYS.username]: "pelda_user" }, keyring()),
      reporter: createReporter({ json: false, debugDir: null, stderr: err.stream }),
      headed: false
    });
    expect(code).toBe(EXIT_CODES.noCredentials);
    expect(err.output).toContain("Hiányos env-belépő");
  });
});
