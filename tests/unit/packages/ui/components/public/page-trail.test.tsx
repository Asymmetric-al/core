// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PageTrail } from "../../../../../../packages/ui/components/public/page-trail";

afterEach(cleanup);

describe("PageTrail", () => {
  it("renders nothing when there are no ancestor items", () => {
    const { container } = render(<PageTrail items={[]} currentTitle="About" />);

    expect(container.firstChild).toBeNull();
  });

  it("renders a named breadcrumb nav with ordered ancestor links and marks the current page", () => {
    render(
      <PageTrail
        items={[
          { path: "/about", title: "About" },
          { path: "/about/ministry", title: "Ministry" },
        ]}
        currentTitle="Team"
        renderLink={({ href, className, children }) => (
          <a href={href} className={className} data-custom-link="1">
            {children}
          </a>
        )}
      />,
    );

    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(nav).toBeTruthy();

    const about = screen.getByRole<HTMLAnchorElement>("link", {
      name: "About",
    });

    const ministry = screen.getByRole<HTMLAnchorElement>("link", {
      name: "Ministry",
    });

    expect(about.getAttribute("href")).toBe("/about");
    expect(about.dataset.customLink).toBe("1");
    expect(ministry.getAttribute("href")).toBe("/about/ministry");

    const current = screen.getByText("Team");
    expect(current.getAttribute("aria-current")).toBe("page");
  });
});
