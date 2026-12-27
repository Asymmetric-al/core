// @vitest-environment jsdom

import { adaptForAppRouterInstance } from "next/dist/shared/lib/router/adapters";
import pagesRouter from "next/router";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { assert, describe, expect, it } from "vitest";

import { MCShell } from "../../../../apps/admin/app/mc-shell";

function renderShell() {
  const markup = renderToStaticMarkup(
    createElement(
      AppRouterContext,
      { value: adaptForAppRouterInstance(pagesRouter) },
      createElement(
        PathnameContext,
        { value: "/crm" },
        createElement(MCShell, {
          children: createElement("h1", null, "CRM records"),
        }),
      ),
    ),
  );

  return new DOMParser().parseFromString(markup, "text/html");
}

describe("Mission Control shell scrolling", () => {
  it("leaves the window as the scroll container for the header and route toolbars", () => {
    const shell = renderShell();
    const header = shell.querySelector("header");
    assert.isNotNull(header);
    const main = shell.querySelector("main");
    assert.isNotNull(main);
    const column = header.parentElement;
    assert.isNotNull(column);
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
    const header = renderShell().querySelector("header");
    assert.isNotNull(header);
    expect([...header.classList]).toEqual(
      expect.arrayContaining(["sticky", "top-0", "bg-background"]),
    );
    expect(header.className).not.toMatch(/bg-background\/\d+|backdrop-blur/);
  });

  it("prints a page without the header and the navigation", () => {
    const shell = renderShell();

    for (const part of [
      shell.querySelector("header"),
      shell.querySelector('[data-slot="sidebar"]'),
    ]) {
      expect(part?.closest(String.raw`.print\:hidden`)).toBeTruthy();
    }

    expect(
      shell.querySelector("main")?.closest(String.raw`.print\:hidden`),
    ).toBeNull();
  });
});
