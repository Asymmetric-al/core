// @vitest-environment jsdom

import { MCProvider } from "@asym/lib/mission-control/context";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TileCard } from "../../../../apps/admin/features/mission-control/components/tiles/tile-card";

import type { ReactElement } from "react";
import type { Role, Tile } from "@asym/lib/mission-control/types";

const tile: Tile = {
  id: "sign",
  title: "Sign Studio",
  route: "/mc/sign",
  icon: "FileText",
  purpose: "Manage document packets.",
  inside: "Documents and signatures",
  roles: ["admin"],
  quickActions: [
    { label: "Open documents", href: "/mc/sign/documents", icon: "FileText" },
  ],
};

// Tile shortcuts and features are filtered by the viewer's role; an admin
// sees them all unless a test sets another role.
function renderCard(card: ReactElement, role: Role = "admin") {
  vi.stubGlobal("fetch", async (path: string) => {
    if (path !== "/api/auth/session") {
      throw new Error("Unexpected Mission Control request");
    }

    return Response.json({ user: null });
  });

  return render(
    <MCProvider
      initialState={{ role, user: null, tenant: null, capabilities: [] }}
    >
      {card}
    </MCProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Mission Control navigation actions", () => {
  it("offers each tile quick action as a single named navigation target", () => {
    renderCard(<TileCard tile={tile} />);
    const action = screen.getByRole("link", { name: "Open documents" });
    expect(action.getAttribute("href")).toBe("/sign/documents");
    expect(
      screen.getAllByRole("link", { name: "Open Sign Studio" }),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Open documents" })).toBeNull();
  });

  it("links each destination once per directory card", () => {
    renderCard(
      <TileCard
        tile={{
          ...tile,
          quickActions: [
            { label: "Open studio", href: "/sign", icon: "FileText" },
            ...tile.quickActions,
          ],
        }}
      />,
    );

    const hrefs = screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));

    expect(hrefs).toEqual(["/sign", "/sign/documents"]);
    expect(screen.queryByRole("link", { name: "Open studio" })).toBeNull();
  });

  it("omits the shortcut footer when the only shortcut repeats the module link", () => {
    const { container } = renderCard(
      <TileCard
        tile={{
          ...tile,
          quickActions: [
            { label: "Open studio", href: "/mc/sign", icon: "FileText" },
          ],
        }}
      />,
    );

    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("shows every distinct shortcut destination in a named group", () => {
    renderCard(
      <TileCard
        tile={{
          ...tile,
          quickActions: [
            { label: "Documents", href: "/sign/documents" },
            { label: "Packets", href: "/sign/packets" },
            { label: "Templates", href: "/sign/templates" },
            { label: "Audit", href: "/sign/audit" },
            { label: "Documents again", href: "/mc/sign/documents" },
          ],
        }}
      />,
    );
    const group = screen.getByRole("group", { name: "Sign Studio shortcuts" });
    expect(
      [...group.querySelectorAll("a")].map((link) => link.getAttribute("href")),
    ).toEqual([
      "/sign/documents",
      "/sign/packets",
      "/sign/templates",
      "/sign/audit",
    ]);
  });

  it("never truncates module purpose text", () => {
    renderCard(<TileCard tile={tile} />);
    expect(screen.getByText("Manage document packets.").className).not.toMatch(
      /line-clamp-[1-9]/,
    );
  });

  it("keeps feature separators attached to the preceding feature when wrapping", () => {
    renderCard(
      <TileCard tile={{ ...tile, inside: "Packets · Templates · Audit" }} />,
    );
    const features = screen.getByText("Packets · Templates · Audit");
    expect(features.textContent).toBe("Packets · Templates · Audit");
  });

  it("lists role-limited features only for the roles that may open them", () => {
    const admin: Tile = {
      ...tile,
      inside: "Teams · Email delivery",
      roleInside: [{ label: "Eve", roles: ["admin"] }],
    };

    renderCard(<TileCard tile={admin} />);
    expect(screen.getByText(/Email delivery\s·\sEve/)).toBeTruthy();
    cleanup();

    renderCard(<TileCard tile={admin} />, "finance");
    expect(screen.getByText(/Email delivery/)).toBeTruthy();
    expect(screen.queryByText(/Eve/)).toBeNull();
  });
});
