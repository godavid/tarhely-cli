import { defineConfig } from "vitest/config";

// A CI UTC-ben fut, ott a helyi idő és az UTC nem különbözik. A tesztek ezért nyári
// időszámítást használó, eltolt zónában futnak (AGENTS.md, 10. csapda; `apiRow`).
export default defineConfig({
  test: {
    env: { TZ: "America/New_York" }
  }
});
