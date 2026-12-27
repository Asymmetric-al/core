import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../../../../../../");

const mapSource = readFileSync(
  path.join(repoRoot, "packages/ui/components/primitives/map.tsx"),
  "utf-8",
);

describe("Map control visibility", () => {
  it("keeps map-only controls gated on a live map instance", () => {
    expect(mapSource).toMatch(
      /export function MapControls\([\s\S]*?if\s*\(\s*!isLoaded\s*\|\|\s*!map\s*\)\s*\{?\s*return null/,
    );
    expect(mapSource).toMatch(
      /export function MapStyleToggle\([\s\S]*?if\s*\(\s*!isLoaded\s*\|\|\s*!map\s*\)\s*\{?\s*return null/,
    );
  });
});
