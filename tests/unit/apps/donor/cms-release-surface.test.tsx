// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { releaseSurface } from "../../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/release-surface";

afterEach(cleanup);

describe("AL-3339 Extra Gap 10: donor release CTA warns before a new tab", () => {
  it("renders an external-tab action with a visible icon, an sr-only warning, target=_blank and rel=noopener noreferrer", () => {
    render(
      <>
        {releaseSurface.renderAction({
          label: "Give monthly",
          href: "https://partner.example/give",
          emphasis: "secondary",
          openInNewTab: true,
        })}
      </>,
    );

    const link = screen.getByRole("link", {
      name: "Give monthly (opens in a new tab)",
    });

    expect(link.getAttribute("href")).toBe("https://partner.example/give");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");

    const icon = link.querySelector("svg[aria-hidden='true']");

    expect(icon).not.toBeNull();

    const warning = within(link).getByText("(opens in a new tab)");

    expect(warning.classList.contains("sr-only")).toBe(true);
  });

  it("omits target, rel, icon and warning for an action that stays in the same tab", () => {
    render(
      <>
        {releaseSurface.renderAction({
          label: "Give monthly",
          href: "https://partner.example/give",
          emphasis: "secondary",
          openInNewTab: false,
        })}
      </>,
    );

    const link = screen.getByRole("link", { name: "Give monthly" });

    expect(link.hasAttribute("target")).toBe(false);
    expect(link.hasAttribute("rel")).toBe(false);
    expect(link.querySelector("svg")).toBeNull();
    expect(link.textContent).toBe("Give monthly");
  });
});
