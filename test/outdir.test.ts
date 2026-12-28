import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TarhelyError } from "../src/errors.js";
import { parseCli } from "../src/main.js";
import { assertOutDirNotCommittable } from "../src/outdir.js";

const repoRoot = resolve(import.meta.dirname, "..");
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tarhely-outdir-"));
  dirs.push(dir);
  return dir;
}

function tempRepo(gitignore?: string): string {
  const dir = tempDir();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  if (gitignore !== undefined) writeFileSync(join(dir, ".gitignore"), gitignore);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("assertOutDirNotCommittable", () => {
  it("keeps the default --out directory ignored in this repository", () => {
    const outDir = join(repoRoot, parseCli(["download"]).outDir);
    expect(() => assertOutDirNotCommittable(outDir)).not.toThrow();
  });

  it("refuses a directory inside a git work tree that is not ignored", () => {
    const repo = tempRepo();
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely"))).toThrow(TarhelyError);
  });

  it("refuses when only the index file pattern is ignored", () => {
    const repo = tempRepo("*.jsonl\n");
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely"))).toThrow(TarhelyError);
  });

  it("names the --debug-dir in the error for a debug directory", () => {
    const repo = tempRepo();
    expect(() => assertOutDirNotCommittable(join(repo, "debug"), "debug")).toThrow(/--debug-dir/);
  });

  it("allows an ignored directory even before it exists", () => {
    const repo = tempRepo("/tarhely/\n");
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely", "nested"))).not.toThrow();
  });

  it("allows a directory outside any git work tree", () => {
    expect(() => assertOutDirNotCommittable(join(tempDir(), "tarhely"))).not.toThrow();
  });
});

describe("assertOutDirNotCommittable through a symlink", () => {
  // A git 128-as kóddal lép ki, ha az útvonalban symlink van: az őr nem engedheti át némán.
  function symlinkToRepoDir(): { repo: string; link: string } {
    const repo = tempRepo();
    mkdirSync(join(repo, "data"));
    const link = join(tempDir(), "link");
    symlinkSync(join(repo, "data"), link);
    return { repo, link };
  }

  it("refuses an --out path that is a symlink to a non-ignored work tree folder", () => {
    const { link } = symlinkToRepoDir();
    expect(() => assertOutDirNotCommittable(join(link, "out"))).toThrow(/git-repóban van/);
  });

  it("refuses a --debug-dir path that is a symlink to a non-ignored work tree folder", () => {
    const { link } = symlinkToRepoDir();
    expect(() => assertOutDirNotCommittable(join(link, "debug"), "debug")).toThrow(/--debug-dir/);
  });

  it("allows a symlink to an ignored work tree folder", () => {
    const repo = tempRepo("/data/\n");
    mkdirSync(join(repo, "data"));
    const link = join(tempDir(), "link");
    symlinkSync(join(repo, "data"), link);
    expect(() => assertOutDirNotCommittable(join(link, "out"))).not.toThrow();
  });

  it("allows a symlink to a folder outside any git work tree", () => {
    const target = tempDir();
    const link = join(tempDir(), "link");
    symlinkSync(target, link);
    expect(() => assertOutDirNotCommittable(join(link, "out"))).not.toThrow();
  });
});

// A letöltés és a diagnosztika által írt útvonalfajták, szintetikus nevekkel.
const WRITTEN_PATHS = [
  "index.jsonl",
  "szemelyes/2026-01-01_000000012026010100000001_Pelda/meta.json",
  "szemelyes/2026-01-01_000000012026010100000001_Pelda/hatarozat.pdf",
  "szemelyes/2026-01-01_000000012026010100000001_Pelda/csomag.es3",
  "szemelyes/2026-01-01_000000012026010100000001_Pelda/kibontva/melleklet/adat",
  "szemelyes/2026-01-01_000000012026010100000001_Pelda/kibontva/.rejtett",
  "login-hiba.png",
  "login-hiba.aria.yaml"
];

function writeLikeTheTool(outDir: string): void {
  for (const path of WRITTEN_PATHS) {
    mkdirSync(dirname(join(outDir, path)), { recursive: true });
    writeFileSync(join(outDir, path), "minta");
  }
}

function committable(repo: string): string[] {
  return execFileSync("git", ["status", "--porcelain", "-uall"], { cwd: repo, encoding: "utf8" })
    .split("\n")
    .filter((line) => line !== "" && !line.endsWith(".gitignore"));
}

describe("assertOutDirNotCommittable against the paths the tool writes", () => {
  it.each([
    [".*\n!.gitignore\n"],
    ["tarhely/*\n!tarhely/*.es3\n"],
    ["*\n!*/\n!*.pdf\n"],
    ["tarhely/*\n!tarhely/szemelyes/\n"],
    ["*probe*\n"]
  ])("refuses %j for both folders, and leaves no folder behind", (gitignore) => {
    const repo = tempRepo(gitignore);
    const outDir = join(repo, "tarhely");
    expect(() => assertOutDirNotCommittable(outDir)).toThrow(/git-repóban van/);
    expect(() => assertOutDirNotCommittable(outDir, "debug")).toThrow(/--debug-dir/);
    expect(existsSync(outDir)).toBe(false);
  });

  it.each([
    ["/tarhely/\n", "tarhely"],
    ["tarhely\n", "tarhely"],
    ["*\n", "tarhely"],
    [".*\n!.gitignore\n", ".tarhely"],
    ["/private/\n", "private/a/b"],
    ["/:x/\n", ":x"]
  ])("with %j, nothing written under %s can be committed", (gitignore, name) => {
    const repo = tempRepo(gitignore);
    const outDir = join(repo, name);
    assertOutDirNotCommittable(outDir);
    expect(existsSync(outDir)).toBe(false);
    writeLikeTheTool(outDir);
    expect(committable(repo)).toEqual([]);
  });

  it("refuses the work tree root even when every name is ignored", () => {
    const repo = tempRepo("*\n!*.pdf\n");
    expect(() => assertOutDirNotCommittable(repo)).toThrow(/git-repóban van/);
  });

  it("refuses an ignored folder that already holds a tracked file", () => {
    const repo = tempRepo("/tarhely/\n");
    mkdirSync(join(repo, "tarhely"));
    writeFileSync(join(repo, "tarhely", "index.jsonl"), "{}\n");
    execFileSync("git", ["add", "-f", "tarhely/index.jsonl"], { cwd: repo });
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely"))).toThrow(/git-repóban van/);
  });
});

describe("assertOutDirNotCommittable when git cannot answer", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("refuses inside a repository with a broken config", () => {
    const repo = tempRepo("/tarhely/\n");
    appendFileSync(join(repo, ".git", "config"), "[broken\n");
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely"))).toThrow(/Nem tudtam/);
  });

  it("refuses when .git points nowhere", () => {
    const dir = tempDir();
    writeFileSync(join(dir, ".git"), "gitdir: /nincs/ilyen/hely\n");
    expect(() => assertOutDirNotCommittable(join(dir, "tarhely"))).toThrow(/Nem tudtam/);
  });

  it("refuses inside a repository when git cannot be started", () => {
    const repo = tempRepo("/tarhely/\n");
    vi.stubEnv("PATH", tempDir());
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely"))).toThrow(/Nem tudtam/);
  });

  it("still allows a folder with no .git above it when git cannot be started", () => {
    const outDir = join(tempDir(), "tarhely");
    vi.stubEnv("PATH", tempDir());
    expect(() => assertOutDirNotCommittable(outDir)).not.toThrow();
  });
});

describe("assertOutDirNotCommittable with a foreign repository in the environment", () => {
  function bareRepo(): string {
    const dir = tempDir();
    execFileSync("git", ["init", "-q", "--bare"], { cwd: dir });
    return dir;
  }

  it("refuses a non-ignored work tree folder while GIT_DIR points to a bare repository", () => {
    const repo = tempRepo();
    vi.stubEnv("GIT_DIR", bareRepo());
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely"))).toThrow(TarhelyError);
  });

  it("refuses it while GIT_DIR and GIT_WORK_TREE point to another tree", () => {
    const repo = tempRepo();
    vi.stubEnv("GIT_DIR", join(tempRepo(), ".git"));
    vi.stubEnv("GIT_WORK_TREE", tempDir());
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely"))).toThrow(TarhelyError);
  });

  it("refuses when a foreign ignore-all rule would answer for the folder", () => {
    const repo = tempRepo();
    const other = tempRepo();
    writeFileSync(join(other, ".git/info/exclude"), "*\n");
    vi.stubEnv("GIT_DIR", join(other, ".git"));
    vi.stubEnv("GIT_WORK_TREE", dirname(repo));
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely"))).toThrow(TarhelyError);
  });

  it("still refuses what only the repository from the environment would commit", () => {
    const tree = tempDir();
    vi.stubEnv("GIT_DIR", bareRepo());
    vi.stubEnv("GIT_WORK_TREE", tree);
    expect(() => assertOutDirNotCommittable(join(tree, "tarhely"))).toThrow(TarhelyError);
  });

  it("allows a folder both readings ignore", () => {
    const repo = tempRepo("/tarhely/\n");
    vi.stubEnv("GIT_DIR", bareRepo());
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely"))).not.toThrow();
  });
});

// A root és a Windows az olvasási jog elvételét nem érvényesíti.
describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "assertOutDirNotCommittable with an unreadable ignore file",
  () => {
    it.each([
      [".gitignore", "data/.gitignore"],
      ["info/exclude", ".git/info/exclude"]
    ])("refuses when %s cannot be read", (_name, file) => {
      const repo = tempRepo("tarhely/\n");
      mkdirSync(join(repo, "data"));
      writeFileSync(join(repo, file), "!tarhely\n");
      chmodSync(join(repo, file), 0o000);
      expect(() => assertOutDirNotCommittable(join(repo, "data", "tarhely"))).toThrow(
        /Nem tudtam ellenőrizni/
      );
    });
  }
);
