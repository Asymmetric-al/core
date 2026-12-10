/** @vitest-environment jsdom */

import { createElement, type PropsWithChildren } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// eslint-disable-next-line no-restricted-imports -- AL-1967 Exercise sticky positioning in the actual staff shell.
import { MCShell } from "../../../../apps/admin/app/mc-shell";

vi.mock("@asym/lib/mission-control/context", () => ({
  MCProvider: ({ children }: PropsWithChildren) => children,
  useMC: () => ({ user: null, role: "admin", tenant: null, capabilities: [] }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/crm",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("../../../../apps/admin/app/eve/global-panel", () => ({
  EveGlobalPanel: () => null,
}));

function renderShell() {
  const markup = renderToStaticMarkup(
    createElement(MCShell, {
      children: createElement("h1", null, "CRM records"),
    }),
  );
  return new DOMParser().parseFromString(markup, "text/html");
}

describe("Mission Control shell scrolling", () => {
  it("leaves the window as the scroll container for the header and route toolbars", () => {
    const shell = renderShell();
    const header = shell.querySelector("header")!;
    const main = shell.querySelector("main")!;
    const column = header.parentElement!;
    expect(column.contains(main)).toBe(true);
    expect(column.classList).toContain("min-w-0");
    expect(main.classList).toContain("min-w-0");

    // An overflow ancestor can capture sticky positioning even if it never scrolls.
    for (const start of [header, main]) {
      for (
        let element: Element | null = start;
        element;
        element = element.parentElement
      ) {
        expect(element.className).not.toMatch(
          /(?:^|[\s:])!?overflow(?:-[xy])?-(?:hidden|auto|scroll)(?=!?\s|!?$)/,
        );
      }
    }
  });

  it("pins the opaque header at the top of the viewport", () => {
    const header = renderShell().querySelector("header")!;
    expect([...header.classList]).toEqual(
      expect.arrayContaining(["sticky", "top-0", "bg-background"]),
    );
    expect(header.className).not.toMatch(/bg-background\/\d+|backdrop-blur/);
  });
});
