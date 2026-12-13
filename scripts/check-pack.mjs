// A csomagba csak a `files` listában szereplő tartalom kerülhet (dist, skills, README.md,
// LICENSE, és az npm által mindig hozzáadott package.json). `npm pack --dry-run` nem ír fájlt.
import { execFileSync } from "node:child_process";

const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
  encoding: "utf8",
});
const [pack] = JSON.parse(out);
const allowed = /^(dist\/|skills\/|README\.md$|LICENSE$|package\.json$)/;
const stray = pack.files.map((f) => f.path).filter((p) => !allowed.test(p));
if (stray.length > 0 || !pack.files.some((f) => f.path === "dist/cli.js")) {
  console.error(
    stray.length > 0
      ? `Váratlan fájl a csomagban: ${stray.join(", ")}`
      : "A csomagból hiányzik a dist/cli.js (futott a build?)",
  );
  process.exit(1);
}
console.log(`ok: ${pack.files.length} fájl, ${pack.size} bájt (tömörítve)`);
