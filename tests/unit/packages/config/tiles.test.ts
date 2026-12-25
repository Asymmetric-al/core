import {
  insideForRole,
  isTileAllowed,
  quickActionsForRole,
  tiles,
} from "@asym/config/tiles";
import { mapRoleToMCRole } from "@asym/lib/mission-control/bootstrap";
import { describe, expect, it } from "vitest";

import { STAFF_PERSONAS } from "../../../fixtures/staff-personas";

const adminTile = tiles.find((tile) => tile.id === "admin");

if (!adminTile) {
  throw new Error("Missing administration tile");
}

const features = (line: string) => line.split(" · ");

describe("Administration tile feature line", () => {
  // ADR-0241: Eve is no tenant feature, so no role's "inside" line lists
  // it.
  it("does not list Eve to staff while listing Members to staff", () => {
    expect(features(insideForRole(adminTile, "staff"))).not.toContain("Eve");
    expect(features(insideForRole(adminTile, "staff"))).toContain("Members");
    expect(features(insideForRole(adminTile, "staff"))).toContain(
      "Email delivery",
    );
  });

  it("lists only the shared features to admins, without Eve (ADR-0241)", () => {
    expect(features(insideForRole(adminTile, "admin"))).toEqual([
      "Members",
      "Email delivery",
    ]);
  });

  it("keeps the plain feature line to what every role of the tile can open", () => {
    // Surfaces that print `tile.inside` without a role must not over-promise.
    expect(features(adminTile.inside)).not.toContain("Eve");
  });

  it("returns the plain feature line for tiles with no role-limited features", () => {
    for (const tile of tiles.filter((entry) => !entry.roleInside)) {
      for (const role of ["staff", "admin"] as const) {
        expect(insideForRole(tile, role)).toBe(tile.inside);
      }
    }
  });

  it("only limits features to roles that can open the tile", () => {
    for (const tile of tiles) {
      for (const feature of tile.roleInside ?? []) {
        for (const role of feature.roles) {
          expect(
            Object.values(STAFF_PERSONAS).some(
              (persona) =>
                persona.role === role &&
                isTileAllowed(tile, role, persona.capabilities),
            ),
          ).toBe(true);
        }
      }
    }
  });
});

describe("super admins on Home", () => {
  // Navigation knows no super_admin role: the shell maps a super admin
  // profile to "admin" (packages/lib/mission-control/bootstrap.ts). ADR-0241
  // keeps Eve off tenant Home for that role too.
  it("offers no Eve shortcut to a super admin through the admin role", () => {
    const role = mapRoleToMCRole("super_admin");
    expect(role).toBe("admin");

    const adminHrefs = quickActionsForRole(adminTile, role).map(
      (action) => action.href,
    );

    expect(adminHrefs).not.toContain("/settings/eve");
    expect(adminHrefs).not.toContain("/admin/eve");
    expect(features(insideForRole(adminTile, role))).not.toContain("Eve");
  });

  it("points the Administration tile and its quick actions at /settings routes", () => {
    expect(adminTile.route).toBe("/settings");
    expect(adminTile.route).not.toBe("/admin");

    const adminActions = quickActionsForRole(adminTile, "admin").map(
      (action) => action.href,
    );

    expect(adminActions).toEqual(["/settings", "/settings/teams"]);
    expect(
      adminActions.filter(
        (href) => href === "/admin" || href.startsWith("/admin/"),
      ),
    ).toEqual([]);
    expect(
      quickActionsForRole(adminTile, "staff").map((action) => action.href),
    ).toEqual(["/settings", "/settings/teams"]);
  });
});

describe("Mobilize copy", () => {
  it("does not describe Locations as a public map, which AL-2680 removed", async () => {
    const { WORKFLOWS } = await import("@asym/lib/mission-control/tiles");
    const mobilize = tiles.find((tile) => tile.id === "mobilize");
    const workflow = WORKFLOWS.find((entry) => entry.id === "field-locations");

    expect(mobilize?.purpose).toBeDefined();
    expect(workflow?.description).toBeDefined();
    expect(mobilize?.purpose).not.toMatch(/public map/i);
    expect(workflow?.description).not.toMatch(/public map/i);
  });
});
