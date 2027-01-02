// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";

import {
  MenuPreview,
  SiteChromeProvider,
  SiteFooterBrandSlot,
  SiteFooterMenuSlot,
  SiteNavbar,
  SyncSiteChrome,
} from "../../../../packages/ui/components/public/navbar";
import {
  Footer,
  FooterBrand,
  FooterLinkSection,
} from "../../../../packages/ui/components/public/footer";
import { NavbarClient } from "../../../../packages/ui/components/public/navbar-client";

const navigation = vi.hoisted(() => ({ pathname: "/", reads: 0 }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The server-render check counts pathname reads even when no current link is marked. A pathname provider alone cannot detect that read before hydration.
vi.mock("next/navigation", () => ({
  usePathname: () => {
    navigation.reads += 1;

    return navigation.pathname;
  },
}));

const router = {
  asPath: "/",
  back: vi.fn(),
  basePath: "",
  beforePopState: vi.fn(),
  events: { emit: vi.fn(), off: vi.fn(), on: vi.fn() },
  forward: vi.fn(),
  isFallback: false,
  isLocaleDomain: false,
  isPreview: false,
  isReady: true,
  pathname: "/",
  prefetch: vi.fn(async () => undefined),
  push: vi.fn(async () => true),
  query: {},
  reload: vi.fn(),
  replace: vi.fn(async () => true),
  route: "/",
};

let root: Root | undefined;

beforeEach(() => {
  navigation.pathname = "/";
  navigation.reads = 0;
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderMenuPreview(purpose: "primary" | "footer") {
  const { container } = render(
    <MenuPreview
      purpose={purpose}
      siteName="North"
      items={[
        {
          label: "Our work",
          items: [{ label: "Teach with us", href: "/training/teams/teachers" }],
        },
        {
          label: "Partners",
          href: "https://example.org/",
          opensInNewTab: true,
        },
      ]}
    />,
  );

  expect(container.querySelector("a")).toBeNull();
  expect(navigation.reads).toBe(0);

  const menu = screen.getByRole("navigation", {
    name: purpose === "primary" ? "Main navigation" : "Footer navigation",
  });

  expect(
    within(menu)
      .getByRole("button", {
        name: /Partners.*opens in a new tab/,
        description: "https://example.org/",
      })
      .getAttribute("aria-disabled"),
  ).toBe("true");

  return within(menu);
}

const previewDestination = {
  name: "Teach with us",
  description: "/training/teams/teachers",
};

test("main preview shows the visitor groups and returns focus without following a destination", () => {
  const menu = renderMenuPreview("primary");
  const group = menu.getByText("Our work");
  fireEvent.click(group);
  expect(group.closest("details")?.open).toBe(true);

  const link = menu.getByRole("button", previewDestination);
  expect(link.getAttribute("aria-disabled")).toBe("true");
  link.focus();
  expect(document.activeElement).toBe(link);
  fireEvent.keyDown(link, { key: "Escape" });
  expect(document.activeElement).toBe(group);
});

test("footer preview shows the visitor groups without following a destination", () => {
  const menu = renderMenuPreview("footer");
  expect(menu.getByText("Our work")).toBeTruthy();
  expect(
    menu.getByRole("button", previewDestination).getAttribute("aria-disabled"),
  ).toBe("true");
});

function publicNavbar() {
  return (
    <NavbarClient
      navLinks={[
        { label: "Mission", href: "/about" },
        { label: "Deployments", href: "/workers" },
      ]}
      homeHref="/"
      siteName="Give Hope"
      shortName="GH"
    />
  );
}

test("removes closed mobile links from keyboard navigation and owns dismissal with a dialog", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  render(
    <NavbarClient
      navLinks={[{ label: "Workers", href: "/workers" }]}
      siteName="Give Hope"
      shortName="GH"
    />,
  );
  expect(document.querySelector("#mobile-menu")).toBeNull();
  const trigger = screen.getByRole("button", { name: "Open menu" });
  fireEvent.click(trigger);
  await expect(
    screen.findByRole("dialog", { name: "Main navigation" }),
  ).resolves.toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("shows the name alone, with no link, no menu, no navigation landmark and no listener, when it has no home or links", () => {
  const matchMedia = vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));

  vi.stubGlobal("matchMedia", matchMedia);
  const scroll = vi.spyOn(window, "addEventListener");
  render(<NavbarClient siteName="Give Hope" shortName="GH" />);

  expect(screen.queryAllByRole("navigation")).toEqual([]);
  expect(screen.getByRole("banner").textContent).toContain("Give Hope");
  expect(screen.queryByRole("button", { name: "Open menu" })).toBeNull();
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual(["#main-content"]);
  expect(matchMedia).not.toHaveBeenCalled();
  expect(scroll.mock.calls.map(([type]) => type)).not.toContain("scroll");
});

test("shows an organization's Site by its own name and initials, links the name home and draws its menu", () => {
  render(
    <SiteNavbar
      site={{
        name: "Harbor Light Mission",
        menu: [{ label: "About us", href: "/about-us" }],
      }}
    />,
  );
  const banner = screen.getByRole("banner");
  expect(banner.textContent).toContain("Harbor Light Mission");
  expect(banner.textContent).toContain("HL");
  expect(banner.textContent).not.toMatch(/give ?hope/i);
  const nav = screen.getByRole("navigation", { name: "Main navigation" });
  expect(
    within(nav)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")),
  ).toEqual(["/", "/about-us"]);
});

test("keeps two links to the same page apart", () => {
  const complaint = vi.spyOn(console, "error").mockReturnValue();
  const guide = { label: "Guide", href: "/guide" };
  const camp = { label: "Camp", href: "/guide" };

  const view = render(<NavbarClient navLinks={[guide, camp]} />);
  view.rerender(<NavbarClient navLinks={[camp, guide]} />);

  expect(
    within(screen.getByRole("navigation", { name: "Main navigation" }))
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Camp", "Guide"]);
  expect(complaint).not.toHaveBeenCalled();
});

test("keeps keyboard focus on the skip link when the streamed header replaces its fallback", () => {
  const view = render(
    <SiteChromeProvider>
      <SiteNavbar key="fallback" site={null} />
    </SiteChromeProvider>,
  );

  const skip = screen.getByRole("link", { name: "Skip to main content" });
  skip.focus();

  view.rerender(
    <SiteChromeProvider>
      <SiteNavbar
        key="served"
        site={{
          name: "Harbor Light Mission",
          menu: [{ label: "About us", href: "/about-us" }],
        }}
      />
    </SiteChromeProvider>,
  );

  expect(screen.getByRole("banner").textContent).toContain(
    "Harbor Light Mission",
  );
  expect(screen.getByRole("link", { name: "Skip to main content" })).toBe(skip);
  expect(document.activeElement).toBe(skip);
});

test("shows neither Core's name nor any other while the Site is not known, and no menu", () => {
  render(<SiteNavbar site={null} />);
  const banner = screen.getByRole("banner");
  expect(banner.textContent).toBe("Skip to main content");
  expect(screen.queryAllByRole("navigation")).toEqual([]);
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual(["#main-content"]);
});

test("keeps a Site's menu and links no name home when the name cannot be shown", () => {
  render(
    <SiteNavbar
      site={{ name: null, menu: [{ label: "About us", href: "/about-us" }] }}
    />,
  );
  const nav = screen.getByRole("navigation", { name: "Main navigation" });
  expect(
    within(nav)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")),
  ).toEqual(["/about-us"]);
});

test("links the name home only when it is given a home address", () => {
  render(publicNavbar());
  const nav = screen.getByRole("navigation", { name: "Main navigation" });
  expect(
    within(nav)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")),
  ).toEqual(["/", "/about", "/workers"]);
});

test("marks the open section in the desktop links and the phone menu", async () => {
  navigation.pathname = "/workers/42";
  render(publicNavbar());

  const nav = screen.getByRole("navigation", { name: "Main navigation" });
  await waitFor(() =>
    expect(
      within(nav)
        .getByRole("link", { name: "Deployments" })
        .getAttribute("aria-current"),
    ).toBe("true"),
  );
  expect(
    within(nav)
      .getByRole("link", { name: "Mission" })
      .hasAttribute("aria-current"),
  ).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
  const menu = await screen.findByRole("dialog", { name: "Main navigation" });
  expect(
    within(menu)
      .getByRole("link", { name: "Deployments" })
      .getAttribute("aria-current"),
  ).toBe("true");
  expect(
    within(menu)
      .getByRole("link", { name: "Mission" })
      .hasAttribute("aria-current"),
  ).toBe(false);
});

test("moves the mark when the visitor goes to another page", async () => {
  navigation.pathname = "/about";
  const { rerender } = render(publicNavbar());
  const mission = screen.getByRole("link", { name: "Mission" });
  const deployments = screen.getByRole("link", { name: "Deployments" });
  await waitFor(() =>
    expect(mission.getAttribute("aria-current")).toBe("page"),
  );

  navigation.pathname = "/workers";
  rerender(publicNavbar());
  await waitFor(() =>
    expect(deployments.getAttribute("aria-current")).toBe("page"),
  );
  expect(mission.hasAttribute("aria-current")).toBe(false);

  navigation.pathname = "/workers/42";
  rerender(publicNavbar());
  await waitFor(() =>
    expect(deployments.getAttribute("aria-current")).toBe("true"),
  );

  // A sibling path that only starts with the same letters is another page.
  navigation.pathname = "/aboutness";
  rerender(publicNavbar());
  await waitFor(() =>
    expect(deployments.hasAttribute("aria-current")).toBe(false),
  );
  expect(mission.hasAttribute("aria-current")).toBe(false);
});

// The public routes prerender their navbar; a pathname read there is request
// data for every route with a dynamic param (static-shell-contract.test.ts).
test("reads no URL on the server and marks the current page once hydrated", async () => {
  navigation.pathname = "/workers";
  const html = renderToString(publicNavbar());
  expect(navigation.reads).toBe(0);
  expect(html).not.toContain("aria-current");

  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);

  const serverLink = within(container).getByRole("link", {
    name: "Deployments",
  });

  const errors: unknown[] = [];
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => {
    root = hydrateRoot(container, publicNavbar(), {
      onRecoverableError: (error) => {
        errors.push(error);
      },
    });
  });

  expect(errors).toEqual([]);
  expect(
    consoleError.mock.calls
      .map((args) => args.join(" "))
      .filter((message) =>
        /hydrated|hydration|server rendered|didn't match/i.test(message),
      ),
  ).toEqual([]);
  const link = within(container).getByRole("link", { name: "Deployments" });
  expect(link).toBe(serverLink);
  expect(link.getAttribute("aria-current")).toBe("page");
});

test("gives a 12-link mobile menu a vertically scrollable container so all links stay reachable on short screens", async () => {
  const navLinks = Array.from({ length: 12 }, (_, index) => ({
    label: `Page ${index + 1}`,
    href: `/page-${index + 1}`,
  }));

  render(
    <NavbarClient
      navLinks={navLinks}
      homeHref="/"
      siteName="Harbor Light Mission"
      shortName="HL"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
  const dialog = await screen.findByRole("dialog", { name: "Main navigation" });
  expect(within(dialog).getAllByRole("link")).toHaveLength(12);
  const lastLink = within(dialog).getByRole("link", { name: "Page 12" });
  const scrollRegion = lastLink.closest(".overflow-y-auto");
  expect(scrollRegion).not.toBeNull();
  expect(scrollRegion?.className).toContain("min-h-0");
});

test("updates mounted header menu and footer brand immediately when a navigated page syncs fresh Site chrome", async () => {
  const initial = {
    name: "Harbor Light Mission",
    menu: [
      { label: "Where we serve", href: "/about-us" },
      { label: "Worker Restricted", href: "/worker-restricted" },
    ],
  };

  const { rerender } = render(
    <SiteChromeProvider>
      <SiteNavbar site={initial} />
      <SyncSiteChrome site={initial} />
      <footer>
        <SiteFooterBrandSlot initialName={initial.name} />
      </footer>
    </SiteChromeProvider>,
  );

  expect(screen.getByRole("banner").textContent).toContain("Worker Restricted");
  expect(screen.getByRole("contentinfo").textContent).toContain(
    "Harbor Light Mission",
  );

  rerender(
    <SiteChromeProvider>
      <SiteNavbar site={initial} />
      <SyncSiteChrome site={{ name: "Harbor Light Mission", menu: [] }} />
      <footer>
        <SiteFooterBrandSlot initialName={initial.name} />
      </footer>
    </SiteChromeProvider>,
  );

  await waitFor(() =>
    expect(screen.getByRole("banner").textContent).not.toContain(
      "Worker Restricted",
    ),
  );
  expect(screen.getByRole("banner").textContent).toContain(
    "Harbor Light Mission",
  );
  expect(screen.getByRole("contentinfo").textContent).toContain(
    "Harbor Light Mission",
  );

  rerender(
    <SiteChromeProvider>
      <SiteNavbar site={initial} />
      <SyncSiteChrome site={null} />
      <footer>
        <SiteFooterBrandSlot initialName={initial.name} />
      </footer>
    </SiteChromeProvider>,
  );

  await waitFor(() =>
    expect(screen.getByRole("banner").textContent).not.toContain(
      "Harbor Light Mission",
    ),
  );
  expect(screen.getByRole("contentinfo").textContent).not.toContain(
    "Harbor Light Mission",
  );
});

test("AL-3339 ISM-03c: a menu link that opens in a new tab names itself for the screen reader, shows a visible icon, and carries noopener noreferrer in the bar and the phone menu", async () => {
  render(
    <RouterContext.Provider value={router}>
      <NavbarClient
        navLinks={[
          { label: "Mission", href: "/about" },
          {
            label: "Partner",
            href: "https://partner.example/team",
            opensInNewTab: true,
          },
        ]}
        siteName="Give Hope"
      />
    </RouterContext.Provider>,
  );

  const bar = screen.getByRole("navigation", { name: "Main navigation" });

  const partnerBar = within(bar).getByRole("link", {
    name: "Partner (opens in a new tab)",
  });

  expect(partnerBar.getAttribute("target")).toBe("_blank");
  expect(partnerBar.getAttribute("rel")).toBe("noopener noreferrer");
  expect(partnerBar.querySelector("svg[aria-hidden='true']")).not.toBeNull();

  const missionBar = within(bar).getByRole("link", { name: "Mission" });

  expect(missionBar.hasAttribute("target")).toBe(false);
  expect(missionBar.hasAttribute("rel")).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
  const dialog = await screen.findByRole("dialog", { name: "Main navigation" });

  const partnerSheet = within(dialog).getByRole("link", {
    name: "Partner (opens in a new tab)",
  });

  expect(partnerSheet.getAttribute("target")).toBe("_blank");
  expect(partnerSheet.getAttribute("rel")).toBe("noopener noreferrer");
  expect(partnerSheet.querySelector("svg[aria-hidden='true']")).not.toBeNull();
});

test("AL-3339 ISM-03c: toggling opensInNewTab updates Site chrome even when name, menu length, labels and hrefs are unchanged", async () => {
  const partner = { label: "Partner", href: "https://partner.example/team" };
  const base = { name: "Harbor Light Mission", menu: [partner] };

  const { rerender } = render(
    <SiteChromeProvider>
      <SiteNavbar site={base} />
      <SyncSiteChrome site={base} />
    </SiteChromeProvider>,
  );

  const sameTabLink = screen.getByRole("link", { name: "Partner" });

  expect(sameTabLink.hasAttribute("target")).toBe(false);

  rerender(
    <SiteChromeProvider>
      <SiteNavbar site={base} />
      <SyncSiteChrome
        site={{ ...base, menu: [{ ...partner, opensInNewTab: true }] }}
      />
    </SiteChromeProvider>,
  );

  await waitFor(() =>
    expect(
      screen
        .getByRole("link", { name: "Partner (opens in a new tab)" })
        .getAttribute("target"),
    ).toBe("_blank"),
  );
});

test("AL-2671: a menu link to a place on a page is the browser's own link, which marks that place as the one asked for, and still closes the menu", async () => {
  const asPublished = `${window.location.origin}/#support-our-ministry`;
  render(
    <RouterContext.Provider value={router}>
      <NavbarClient
        navLinks={[
          { label: "Mission", href: "/about" },
          { label: "Give", href: "/#support-our-ministry" },
          { label: "Ways to give", href: asPublished },
        ]}
        siteName="Give Hope"
      />
    </RouterContext.Provider>,
  );

  const press = async (name: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const menu = await screen.findByRole("dialog");
    const link = within(menu).getByRole("link", { name });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      link.dispatchEvent(click);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    return {
      byRouter: click.defaultPrevented,
      href: link.getAttribute("href"),
    };
  };

  await expect(press("Give")).resolves.toEqual({
    byRouter: false,
    href: "/#support-our-ministry",
  });
  await expect(press("Ways to give")).resolves.toEqual({
    byRouter: false,
    href: asPublished,
  });
  await expect(press("Mission")).resolves.toEqual({
    byRouter: true,
    href: "/about",
  });
});

function letClosingAnimationsLastOneTask() {
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [
      {
        finished: new Promise((resolve) => {
          setImmediate(resolve);
        }),
      },
    ],
  });
  onTestFinished(() => {
    Reflect.deleteProperty(Element.prototype, "getAnimations");
  });
}

test("AL-2671: a menu link to a place on this page leaves the keyboard at that place, and every other way out of the menu gives it back to the menu button", async () => {
  letClosingAnimationsLastOneTask();
  window.history.replaceState(null, "", "/");
  render(
    <RouterContext.Provider value={router}>
      <NavbarClient
        navLinks={[
          { label: "Mission", href: "/about" },
          { label: "Give", href: "/#support-our-ministry" },
          {
            label: "Ways to give",
            href: `${window.location.origin}/#support-our-ministry`,
          },
          { label: "Events", href: "/#events" },
          { label: "Team", href: "/about#support-our-ministry" },
        ]}
        siteName="Give Hope"
      />
      <main>
        <section id="support-our-ministry">
          <a href="/checkout">Give to Mission Fund</a>
        </section>
      </main>
    </RouterContext.Provider>,
  );
  const trigger = screen.getByRole("button", { name: "Open menu" });

  const openMenu = async () => {
    trigger.focus();
    fireEvent.click(trigger);

    return await screen.findByRole("dialog", { name: "Main navigation" });
  };

  const focusOnceClosed = async () => {
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    return document.activeElement;
  };

  const follow = async (name: string, keys: MouseEventInit = {}) => {
    const link = within(await openMenu()).getByRole("link", { name });
    link.focus();
    act(() => {
      link.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, ...keys }),
      );
    });

    return await focusOnceClosed();
  };

  await expect(follow("Give")).resolves.toBe(document.body);
  expect(window.location.hash).toBe("#support-our-ministry");
  await expect(follow("Give")).resolves.toBe(document.body);
  await expect(follow("Give", { ctrlKey: true })).resolves.toBe(trigger);

  window.history.replaceState(null, "", "/");
  await expect(follow("Ways to give")).resolves.toBe(document.body);

  await expect(follow("Events")).resolves.toBe(trigger);
  expect(window.location.hash).toBe("#events");
  await expect(follow("Mission")).resolves.toBe(trigger);

  window.history.replaceState(null, "", "/#support-our-ministry");
  await expect(follow("Mission")).resolves.toBe(trigger);
  await expect(follow("Team")).resolves.toBe(trigger);

  await expect(follow("Give")).resolves.toBe(document.body);
  await openMenu();
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
  await expect(focusOnceClosed()).resolves.toBe(trigger);

  await expect(follow("Give")).resolves.toBe(document.body);
  fireEvent.click(
    within(await openMenu()).getByRole("button", { name: "Close" }),
  );
  await expect(focusOnceClosed()).resolves.toBe(trigger);
});

test("closing a group on plain article text returns focus to its label, while a link keeps focus", () => {
  render(
    <>
      <NavbarClient
        navLinks={[
          { label: "About", items: [{ label: "Story", href: "/story" }] },
        ]}
      />
      <main tabIndex={-1}>
        <p>News from the field</p>
        <a href="#news">Other news</a>
      </main>
    </>,
  );

  const about = within(
    screen.getByRole("navigation", { name: "Main navigation" }),
  ).getByText("About");

  fireEvent.click(about);
  expect(about.closest("details")?.open).toBe(true);
  screen.getByRole("main").focus();
  fireEvent.click(screen.getByText("News from the field"));
  expect(about.closest("details")?.open).toBe(false);
  expect(document.activeElement).toBe(about);

  const link = screen.getByRole("link", { name: "Other news" });
  fireEvent.click(about);
  expect(about.closest("details")?.open).toBe(true);
  link.focus();
  fireEvent.click(link);
  expect(about.closest("details")?.open).toBe(false);
  expect(document.activeElement).toBe(link);
});

test("an open group stays open for a link that opens in a new tab, and closes when its page opens here", () => {
  render(
    <NavbarClient
      navLinks={[
        {
          label: "About",
          items: [
            { label: "Story", href: "/story" },
            {
              label: "Partner",
              href: "https://partner.example",
              opensInNewTab: true,
            },
          ],
        },
      ]}
    />,
  );

  const bar = within(
    screen.getByRole("navigation", { name: "Main navigation" }),
  );

  const about = bar.getByText("About");
  fireEvent.click(about);
  const group = about.closest("details");
  const partner = bar.getByRole("link", { name: /^Partner/ });
  const story = bar.getByRole("link", { name: "Story" });

  partner.focus();
  fireEvent.click(partner);
  expect(group?.open).toBe(true);
  expect(document.activeElement).toBe(partner);

  story.focus();

  for (const key of ["ctrlKey", "metaKey", "shiftKey"]) {
    fireEvent.click(story, { [key]: true });
    expect(group?.open).toBe(true);
    expect(document.activeElement).toBe(story);
  }

  fireEvent.click(story);
  expect(group?.open).toBe(false);
});

test("Escape returns to the open group's label when its link loses focus to the document", () => {
  render(
    <NavbarClient
      navLinks={[
        { label: "About", items: [{ label: "Story", href: "/story" }] },
      ]}
    />,
  );

  const bar = within(
    screen.getByRole("navigation", { name: "Main navigation" }),
  );

  const about = bar.getByText("About");
  fireEvent.click(about);
  const story = bar.getByRole("link", { name: "Story" });
  story.focus();
  expect(document.activeElement).toBe(story);
  story.blur();
  expect(document.activeElement).toBe(document.body);
  expect(about.closest("details")?.open).toBe(true);

  fireEvent.keyDown(document.body, { key: "Escape" });

  expect(about.closest("details")?.open).toBe(false);
  expect(document.activeElement).toBe(about);
});

test.each(["next group", "input", "Escape outside"])(
  "closing a menu group preserves focus on the new target for %s",
  (action) => {
    render(
      <>
        <NavbarClient
          navLinks={[
            { label: "About", items: [{ label: "Story", href: "/story" }] },
            { label: "More", items: [{ label: "News", href: "/news" }] },
          ]}
        />
        <input aria-label="Search" />
      </>,
    );

    const bar = within(
      screen.getByRole("navigation", { name: "Main navigation" }),
    );

    const about = bar.getByText("About");

    const target =
      action === "next group"
        ? bar.getByText("More")
        : screen.getByRole("textbox");

    fireEvent.click(about);
    expect(about.closest("details")?.open).toBe(true);
    target.focus();
    expect(document.activeElement).toBe(target);

    if (action === "Escape outside") {
      fireEvent.keyDown(target, { key: "Escape" });
    } else {
      fireEvent.click(target);
    }

    expect(about.closest("details")?.open).toBe(false);
    expect(document.activeElement).toBe(target);
  },
);

test("the footer names the organization before the menu and giving columns", () => {
  render(
    <Footer
      brand={<FooterBrand name="City Mission" />}
      menu={
        <SiteFooterMenuSlot
          initialMenu={[
            { label: "Work", items: [{ label: "Letters", href: "/letters" }] },
          ]}
        />
      }
      giving={
        <FooterLinkSection
          title="Giving"
          links={[{ label: "Portal", href: "/portal" }]}
        />
      }
    />,
  );

  const footer = screen.getByRole("contentinfo");
  const name = within(footer).getByText("City Mission");
  const columns = within(footer).getAllByRole("heading", { level: 2 });
  expect(columns.map((heading) => heading.textContent)).toEqual([
    "Work",
    "Giving",
  ]);

  for (const heading of columns) {
    expect(name.compareDocumentPosition(heading)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  }
});

test("footer columns stand in the saved order, and links next to each other share one", () => {
  render(
    <SiteFooterMenuSlot
      initialMenu={[
        { label: "Contact", href: "/contact" },
        {
          label: "Work",
          items: [
            { label: "Letters", href: "/letters" },
            { label: "Team", href: "/team" },
          ],
        },
        { label: "Privacy", href: "/privacy" },
        { label: "Terms", href: "/terms" },
      ]}
    />,
  );

  const footer = screen.getByRole("navigation", { name: "Footer navigation" });

  const columns = [...footer.children].map((column) => ({
    heading: column.querySelector("h2")?.textContent,
    links: [...column.querySelectorAll("a")].map((link) => link.textContent),
  }));

  expect(columns).toEqual([
    { heading: undefined, links: ["Contact"] },
    { heading: "Work", links: ["Letters", "Team"] },
    { heading: undefined, links: ["Privacy", "Terms"] },
  ]);
});

test("main and footer lists use a disclosure and a heading for the same one-link group", async () => {
  navigation.pathname = "/letters";

  const group = {
    label: "Work",
    items: [{ label: "Letters", href: "/letters" }],
  };

  render(
    <>
      <SiteNavbar
        site={{
          name: "Mission",
          menu: [group, { label: "Give", href: "/give", prominent: true }],
        }}
      />
      <SiteFooterMenuSlot
        initialMenu={[
          group,
          {
            label: "Partner",
            href: "https://example.com",
            opensInNewTab: true,
          },
        ]}
      />
    </>,
  );
  const bar = screen.getByRole("navigation", { name: "Main navigation" });
  const footer = screen.getByRole("navigation", { name: "Footer navigation" });
  expect(within(footer).getByRole("heading", { name: "Work" })).not.toBeNull();
  expect(
    within(footer)
      .getByRole("link", { name: /opens in a new tab/ })
      .getAttribute("rel"),
  ).toBe("noopener noreferrer");
  expect(
    within(footer)
      .getByRole("link", { name: "Letters" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(within(bar).getByText("Give").closest("li")).not.toBeNull();
  const summary = within(bar).getByText("Work");
  const details = summary.closest("details");
  expect(details?.getAttribute("name")).toBe("main-navigation");
  expect(summary.classList.contains("underline")).toBe(true);
  expect(summary.getAttribute("aria-current")).toBe("true");
  fireEvent.click(summary);
  const link = within(bar).getByRole("link", { name: "Letters" });
  expect(link.closest("ul")?.closest("li")).not.toBeNull();
  expect(link.getAttribute("aria-current")).toBe("page");
  fireEvent.keyDown(link, { key: "Escape" });
  expect(details?.open).toBe(false);
  expect(document.activeElement).toBe(summary);
  fireEvent.click(summary);
  fireEvent.click(document.body);
  expect(details?.open).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("heading", { name: "Work" })).not.toBeNull();
  expect(within(dialog).getByRole("link", { name: "Letters" })).not.toBeNull();
});

test("six menu links are in the first response even before the drawer opens", () => {
  const links = Array.from({ length: 6 }, (_, i) => ({
    label: `Link ${i}`,
    href: `/link-${i}`,
  }));

  expect(renderToString(<NavbarClient navLinks={links} />)).toContain(
    'href="/link-5"',
  );
});
