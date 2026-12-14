// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  LifeBuoy,
  Users,
} from "../../../../packages/ui/node_modules/lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { AccountMenu } from "../../../../packages/ui/components/app-shell/account-menu";
import { MobileTabBar } from "../../../../packages/ui/components/app-shell/mobile-tab-bar";
import { PageHeader } from "../../../../packages/ui/components/page-header";
import { PageShell } from "../../../../packages/ui/components/primitives/page-shell";
import {
  Footer,
  siteInitials,
} from "../../../../packages/ui/components/public/footer";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "../../../../packages/ui/components/shadcn/carousel";
import { PaginationLink } from "../../../../packages/ui/components/shadcn/pagination";

afterEach(cleanup);

describe("AccountMenu external links", () => {
  it("opens an external link in a new tab and keeps its label and icon", async () => {
    render(
      <AccountMenu
        name="Ana Ruiz"
        links={[
          {
            label: "Help centre",
            href: "https://help.example.org",
            icon: LifeBuoy,
            external: true,
          },
        ]}
        onSignOut={() => undefined}
      />,
    );

    fireEvent.click(screen.getByTestId("account-menu"));

    const item = await screen.findByRole("menuitem", { name: "Help centre" });

    expect(item.tagName).toBe("A");
    expect(item.getAttribute("href")).toBe("https://help.example.org");
    expect(item.getAttribute("target")).toBe("_blank");
    expect(item.getAttribute("rel")).toBe("noopener noreferrer");
    expect(item.getAttribute("data-slot")).toBe("dropdown-menu-item");
    expect(item.querySelector("svg[aria-hidden]")).not.toBeNull();
  });
});

describe("PaginationLink", () => {
  it("renders its content inside the link and marks the current page", () => {
    const markup = renderToStaticMarkup(
      <PaginationLink href="?page=2" isActive>
        2
      </PaginationLink>,
    );

    expect(markup).toMatch(/^<a [^>]*aria-current="page"[^>]*>2<\/a>$/);
    expect(markup).toContain('href="?page=2"');
  });
});

describe("empty header and shell slots", () => {
  it("leaves out the page header's action row when its children are empty", () => {
    for (const empty of [null, undefined, false, "", 0]) {
      const markup = renderToStaticMarkup(
        <PageHeader title="Partners">{empty}</PageHeader>,
      );

      expect(markup).not.toContain("sm:shrink-0");
      expect(markup).not.toContain(">0<");
    }

    expect(
      renderToStaticMarkup(
        <PageHeader title="Partners">
          <button type="button">Add</button>
        </PageHeader>,
      ),
    ).toContain("sm:shrink-0");
  });

  it("leaves out the page shell's breadcrumb and action rows when they are empty", () => {
    for (const empty of [null, undefined, false, "", 0]) {
      const markup = renderToStaticMarkup(
        <PageShell title="Funds" breadcrumbs={empty} actions={empty}>
          Body
        </PageShell>,
      );

      expect(markup).not.toContain("mb-4");
      expect(markup).not.toContain("md:shrink-0");
      expect(markup).not.toContain(">0<");
    }

    const filled = renderToStaticMarkup(
      <PageShell
        title="Funds"
        breadcrumbs={<nav>Trail</nav>}
        actions={<button type="button">New</button>}
      >
        Body
      </PageShell>,
    );

    expect(filled).toContain("mb-4");
    expect(filled).toContain("md:shrink-0");
  });
});

describe("MobileTabBar", () => {
  it("sizes its grid to the destinations and badges only real counts", () => {
    const items = [
      { label: "Home", href: "/home", icon: Users },
      { label: "Inbox", href: "/inbox", icon: Users, count: 0 },
      { label: "Tasks", href: "/tasks", icon: Users, count: 12 },
    ];

    render(<MobileTabBar items={items} isActive={() => false} label="Main" />);

    const list = screen.getByRole("list");

    expect(list.className).toContain("grid-cols-3");
    expect(within(list).getAllByText("new")).toHaveLength(1);
    expect(within(list).getByText("9+")).toBeTruthy();
    expect(within(list).queryByText("0")).toBeNull();
  });

  it("falls back to five columns for an unsupported number of destinations", () => {
    render(
      <MobileTabBar
        items={[{ label: "Home", href: "/home", icon: Users, count: 4 }]}
        isActive={() => false}
        label="Main"
      />,
    );

    const list = screen.getByRole("list");

    expect(list.className).toContain("grid-cols-5");
    expect(within(list).getByText("4")).toBeTruthy();
  });
});

describe("public footer", () => {
  it("takes the first whole character of the first two words", () => {
    expect(siteInitials("  grace   church  plant ")).toBe("GC");
    expect(siteInitials("🙂 hope")).toBe("🙂H");
    expect(siteInitials("𝒜lpha")).toBe("𝒜");
    expect(siteInitials("")).toBe("");
  });

  it("credits Asymmetric.al by default and accepts a replacement credit", () => {
    expect(renderToStaticMarkup(<Footer />)).toContain("Asymmetric.al");

    const custom = renderToStaticMarkup(<Footer credit={<span>Ours</span>} />);

    expect(custom).toContain("<span>Ours</span>");
    expect(custom).not.toContain("Asymmetric.al");
  });
});

describe("Carousel controls", () => {
  function controls(
    orientation: "horizontal" | "vertical",
    placement: "inside" | "outside",
  ) {
    const container = document.createElement("div");

    container.innerHTML = renderToStaticMarkup(
      <Carousel orientation={orientation}>
        <CarouselContent>
          <CarouselItem>One</CarouselItem>
        </CarouselContent>
        <CarouselPrevious placement={placement} />
        <CarouselNext placement={placement} />
      </Carousel>,
    );

    const previous = container.querySelector('[data-slot="carousel-previous"]');
    const next = container.querySelector('[data-slot="carousel-next"]');

    return {
      previous: previous?.className ?? "",
      next: next?.className ?? "",
    };
  }

  it("places horizontal controls beside the track", () => {
    const outside = controls("horizontal", "outside");
    const inside = controls("horizontal", "inside");

    expect(outside.previous).toContain("-left-12");
    expect(outside.next).toContain("-right-12");
    expect(inside.previous).toContain("left-2");
    expect(inside.previous).toContain("sm:left-4");
    expect(inside.next).toContain("right-2");
    expect(inside.next).toContain("sm:right-4");
    expect(inside.previous).not.toContain("rotate-90");
  });

  it("places vertical controls above and below the track, rotated", () => {
    const outside = controls("vertical", "outside");
    const inside = controls("vertical", "inside");

    expect(outside.previous).toContain("-top-12");
    expect(outside.next).toContain("-bottom-12");
    expect(inside.previous).toContain("top-2");
    expect(inside.next).toContain("bottom-2");

    for (const className of [
      outside.previous,
      outside.next,
      inside.previous,
      inside.next,
    ]) {
      expect(className).toContain("rotate-90");
      expect(className).toContain("left-1/2");
    }
  });
});
