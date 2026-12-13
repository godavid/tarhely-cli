import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { ask, confirm } from "../src/prompt.js";

function streams() {
  const input = new PassThrough();
  const output = new PassThrough();
  return { input, output };
}

describe("ask", () => {
  it("returns the trimmed answer line", async () => {
    const io = streams();
    const answer = ask("Név: ", io);
    io.input.write("  pelda  \n");
    await expect(answer).resolves.toBe("pelda");
  });

  it("rejects when the input closes before an answer (EOF)", async () => {
    const io = streams();
    const answer = ask("Név: ", io);
    io.input.end();
    await expect(answer).rejects.toThrow(/Megszakítva/);
  });

  it("rejects on EOF for an already empty stream", async () => {
    const io = streams();
    io.input.end();
    await expect(ask("Név: ", io)).rejects.toThrow(/Megszakítva/);
  });
});

describe("confirm", () => {
  it("rejects on EOF instead of settling silently", async () => {
    const io = streams();
    io.input.end();
    await expect(confirm("Biztos?", io)).rejects.toThrow(/Megszakítva/);
  });
});
