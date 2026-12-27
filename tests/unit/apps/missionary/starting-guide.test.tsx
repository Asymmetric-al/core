// @vitest-environment jsdom

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import GettingStartedPage from "../../../../apps/missionary/app/resources/getting-started/page-client";
import ResourcesPage from "../../../../apps/missionary/app/resources/page-client";
import { AppShell } from "../../../../apps/missionary/components/app-shell";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { getQueryClient } from "../../../../packages/database/providers/query-client";

const GUIDE = {
  title: "Your first month",
  introduction: "Welcome.\nTake your time.",
  suggestions: [
    { heading: "Say hello", advice: "Write to one partner.\nOr call." },
    { heading: "Rest", advice: "<b>Take</b> a day off." },
  ],
};

const answers = {
  entry: (): Response | Promise<Response> =>
    Response.json({ state: "offered", title: GUIDE.title }),
  guide: (): Response | Promise<Response> =>
    Response.json({ state: "offered", guide: GUIDE }),
  invitation: (): Response | Promise<Response> =>
    Response.json({ hidden: false }),
};

const OFFERED = { ...answers };

const NONE = () => Response.json({ state: "not_offered" });

const BROKEN = () =>
  Response.json({ error: "The guide couldn’t be read." }, { status: 503 });

let client: QueryClient;

beforeEach(() => {
  Object.assign(answers, OFFERED);
  client = new QueryClient();
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", async (route: string) => {
    switch (route) {
      case "/api/missionary/starting-guide/entry": {
        return await answers.entry();
      }

      case "/api/missionary/starting-guide/invitation": {
        return await answers.invitation();
      }

      case "/api/missionary/support": {
        return Response.json({ state: "not_found" });
      }

      case "/api/missionary/resources/entry": {
        return Response.json({ state: "not_offered" });
      }

      case "/api/missionary/resources": {
        return Response.json({
          offered: false,
          resources: [],
          categories: [],
          total: 0,
          next: null,
        });
      }

      case "/api/missionary/starting-guide": {
        return await answers.guide();
      }

      case "/api/follower-requests?status=pending": {
        return Response.json({ requests: [] });
      }

      case "/api/missionary/portal":
      case "/api/auth/session?profile=1": {
        return Response.json({ error: "Not here" }, { status: 401 });
      }

      default: {
        throw new Error(`Unexpected route ${route}`);
      }
    }
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function show(page: React.ReactNode, pathname = "/resources") {
  return render(
    <PathnameContext value={pathname}>
      <SearchParamsContext value={new URLSearchParams()}>
        <QueryClientProvider client={client}>
          <main>{page}</main>
        </QueryClientProvider>
      </SearchParamsContext>
    </PathnameContext>,
  );
}

const shell = (pathname = "/") =>
  show(
    <AppShell role="missionary">
      <p>Page</p>
    </AppShell>,
    pathname,
  );

const resourcesInMenu = (view: ReturnType<typeof show>) =>
  view
    .queryAllByRole("link", { name: "Resources" })
    .filter((link) => link.closest("[data-slot=sidebar]"));

describe("AL-2147: Resources in the missionary's menu", () => {
  it("shows Resources when a guide is offered", async () => {
    const view = shell();
    const link = await view.findByRole("link", { name: "Resources" });
    expect(link.getAttribute("href")).toBe("/resources");
  });

  it("shows no Resources when none is offered (AC28-R40-01)", async () => {
    answers.entry = NONE;
    const view = shell();
    await waitFor(() =>
      expect(
        client.getQueriesData({ queryKey: ["missionary", "starting-guide"] }),
      ).toHaveLength(1),
    );
    await waitFor(() =>
      expect(
        client.isFetching({ queryKey: ["missionary", "starting-guide"] }),
      ).toBe(0),
    );
    expect(view.queryByRole("link", { name: "Resources" })).toBeNull();
  });

  it("keeps the way in when it cannot tell whether one is offered", async () => {
    answers.entry = BROKEN;
    const view = shell();
    await expect(
      view.findByRole("link", { name: "Resources" }),
    ).resolves.toBeTruthy();
  });
});

describe("AL-2147: the Resources page", () => {
  it("links to Getting started with the guide's own title", async () => {
    const view = show(<ResourcesPage />);
    const link = await view.findByRole("link", { name: /Getting started/ });
    expect(link.getAttribute("href")).toBe("/resources/getting-started");
    expect(link.textContent).toContain("Your first month");
  });

  it("is calm when nothing is offered", async () => {
    answers.entry = NONE;
    const view = show(<ResourcesPage />);
    await expect(
      view.findByText("Nothing here right now"),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("never says there is no guide when it could not read", async () => {
    answers.entry = BROKEN;
    const view = show(<ResourcesPage />);
    const again = await view.findByRole("button", { name: "Try again" });
    expect(view.queryByText("Nothing here right now")).toBeNull();
    answers.entry = OFFERED.entry;
    fireEvent.click(again);
    await expect(
      view.findByRole("link", { name: /Getting started/ }),
    ).resolves.toBeTruthy();
    expect(view.queryByText("We couldn’t load this")).toBeNull();
  });
});

describe("AL-2147: reading the guide", () => {
  it("shows the whole guide as plain text, in the order staff chose (AC28-R39-01)", async () => {
    const view = show(<GettingStartedPage />);
    await view.findByRole("heading", { level: 1, name: "Your first month" });
    expect(
      view
        .getAllByRole("heading", { level: 2 })
        .map(({ textContent }) => textContent),
    ).toEqual(["Say hello", "Rest"]);
    expect(view.getByText("<b>Take</b> a day off.")).toBeTruthy();
    expect(view.container.textContent).toContain("Welcome.\nTake your time.");
    expect(view.container.textContent).toContain(
      "Choose what helps you today. You can use these suggestions in any order and return whenever you need them.",
    );
  });

  it("asks for nothing: no tick box, progress or score (AC28-C41-01)", async () => {
    const view = show(<GettingStartedPage />);
    await view.findByRole("heading", { level: 1, name: "Your first month" });

    for (const role of ["checkbox", "progressbar", "meter", "button"]) {
      expect(view.queryByRole(role)).toBeNull();
    }

    expect(view.container.textContent).not.toMatch(
      /\b(complete|done|step \d|%|overdue|required|must)\b/i,
    );
  });

  it("keeps the text on screen when a later read fails, and says so", async () => {
    const view = show(<GettingStartedPage />);
    await view.findByText("Say hello");
    answers.guide = BROKEN;
    await client.refetchQueries();
    await view.findByText("This may be out of date");
    expect(view.getByText("Say hello")).toBeTruthy();
    expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  describe.each([
    [
      "is still running",
      () => Promise.withResolvers<Response>().promise,
      (view: ReturnType<typeof show>) =>
        view.container.querySelector("[aria-busy=true]"),
    ],
    [
      "fails",
      BROKEN,
      (view: ReturnType<typeof show>) =>
        view.queryByRole("button", { name: "Try again" }),
    ],
  ])("on a later visit whose read %s", (_, later, settled) => {
    it("never shows the text again after Disable (AC28-C45-01)", async () => {
      client = getQueryClient();
      const first = show(<GettingStartedPage />);
      await first.findByText("Say hello");
      first.unmount();
      answers.entry = NONE;
      const resources = show(<ResourcesPage />);
      await resources.findByText("Nothing here right now");
      resources.unmount();
      answers.guide = later;
      const view = show(<GettingStartedPage />);
      await waitFor(() => expect(settled(view)).toBeTruthy());
      expect(view.queryByText("Say hello")).toBeNull();
      expect(view.queryByText("Your first month")).toBeNull();
    });

    it("never shows the text again when the page was only hidden", async () => {
      client = getQueryClient();

      const page = (mode: "visible" | "hidden") => (
        <PathnameContext value="/resources/getting-started">
          <QueryClientProvider client={client}>
            <Activity mode={mode}>
              <GettingStartedPage />
            </Activity>
          </QueryClientProvider>
        </PathnameContext>
      );

      const view = render(page("visible"));
      await view.findByText("Say hello");
      view.rerender(page("hidden"));
      answers.guide = later;
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
      view.rerender(page("visible"));
      await waitFor(() => expect(settled(view)).toBeTruthy());
      expect(view.queryByText("Say hello")).toBeNull();
    });
  });

  it("takes the text off an open page once the menu learns that nothing is offered", async () => {
    const view = show(
      <AppShell role="missionary">
        <GettingStartedPage />
      </AppShell>,
      "/resources/getting-started",
    );

    await view.findByText("Say hello");
    answers.entry = NONE;
    await client.refetchQueries({
      queryKey: ["missionary", "starting-guide", "entry"],
    });
    await view.findByText("Nothing here right now");
    expect(view.queryByText("Say hello")).toBeNull();
  });

  it("does not bring the text back with a read that began before the menu learned of the Disable", async () => {
    const early = Promise.withResolvers<Response>();
    answers.guide = () => early.promise;
    answers.entry = NONE;

    const view = show(
      <AppShell role="missionary">
        <GettingStartedPage />
      </AppShell>,
      "/resources/getting-started",
    );

    await view.findByText("Nothing here right now");
    early.resolve(OFFERED.guide());
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(view.queryByText("Say hello")).toBeNull();
    expect(resourcesInMenu(view)).toHaveLength(0);
    expect(view.getByText("Nothing here right now")).toBeTruthy();
  });

  it("does not bring the menu entry back with a read that began before the page learned of the Disable", async () => {
    const early = Promise.withResolvers<Response>();
    answers.entry = () => early.promise;
    answers.guide = NONE;

    const view = show(
      <AppShell role="missionary">
        <GettingStartedPage />
      </AppShell>,
      "/resources/getting-started",
    );

    await view.findByText("Nothing here right now");
    early.resolve(OFFERED.entry());
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(resourcesInMenu(view)).toHaveLength(0);
    expect(view.getByText("Nothing here right now")).toBeTruthy();
  });

  it("lets a menu check that learned of the Disable finish after an older read of the guide", async () => {
    const later = Promise.withResolvers<Response>();
    answers.entry = () => later.promise;

    const view = show(
      <AppShell role="missionary">
        <GettingStartedPage />
      </AppShell>,
      "/resources/getting-started",
    );

    await waitFor(() => expect(resourcesInMenu(view)).not.toHaveLength(0));
    later.resolve(NONE());
    await view.findByText("Nothing here right now");
    expect(resourcesInMenu(view)).toHaveLength(0);
  });

  it("takes the guide and the menu entry away once staff disable it", async () => {
    const view = show(
      <AppShell role="missionary">
        <GettingStartedPage />
      </AppShell>,
      "/resources/getting-started",
    );

    await view.findByText("Say hello");
    expect(resourcesInMenu(view)).toHaveLength(1);
    answers.guide = NONE;
    answers.entry = NONE;
    await client.refetchQueries();
    await view.findByText("Nothing here right now");
    expect(view.queryByText("Say hello")).toBeNull();
    await waitFor(() => expect(resourcesInMenu(view)).toHaveLength(0));
  });
});
