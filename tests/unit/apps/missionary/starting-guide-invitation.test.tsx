// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import MissionaryDashboardPage from "../../../../apps/missionary/app/page";
import GettingStartedPage from "../../../../apps/missionary/app/resources/getting-started/page-client";
import { AppShell } from "../../../../apps/missionary/components/app-shell";
import { StartingGuideInvitation } from "../../../../apps/missionary/components/starting-guide-invitation";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { Toaster } from "../../../../packages/ui/components/shadcn/sonner";

const TITLE = "Your first month";

const NOTE =
  "Optional suggestions from your organization. Use them in any order.";

const ROUTE = "/api/missionary/starting-guide/invitation";

const NOT_CONFIRMED =
  "We couldn’t confirm that your choice for Home was saved. Please try again.";

const server = {
  offered: true,
  hidden: false,
  invitationStatus: 200,
  saves: new Array<unknown>(),
  save: (): Promise<Response> | null => null,
  read: (): Promise<Response> | null => null,
};

let client: QueryClient;

function answer(route: string, init?: RequestInit) {
  switch (route) {
    case "/api/missionary/starting-guide/entry": {
      return Response.json(
        server.offered
          ? { state: "offered", title: TITLE }
          : { state: "not_offered" },
      );
    }

    case "/api/missionary/starting-guide": {
      return Response.json(
        server.offered
          ? {
              state: "offered",
              guide: {
                title: TITLE,
                introduction: "Welcome.",
                suggestions: [{ heading: "Rest", advice: "Take a day off." }],
              },
            }
          : { state: "not_offered" },
      );
    }

    case ROUTE: {
      if (init?.method === "PUT") {
        const body: unknown = JSON.parse(z.string().parse(init.body));
        server.saves.push(body);
        const held = server.save();

        if (held) {
          return held;
        }

        server.hidden = JSON.stringify(body) === '{"hidden":true}';
      }

      const slow = init?.method === "PUT" ? null : server.read();

      if (slow) {
        return slow;
      }

      return Response.json(
        { hidden: server.hidden },
        { status: server.invitationStatus },
      );
    }

    case "/api/missionary/resources/entry": {
      return Response.json({ state: "not_offered" });
    }

    case "/api/auth/session?profile=1": {
      return Response.json({
        user: { id: "user-1", email: null },
        profile: null,
      });
    }

    default: {
      return Response.json({ error: "Not here" }, { status: 401 });
    }
  }
}

beforeEach(() => {
  Object.assign(server, {
    offered: true,
    hidden: false,
    invitationStatus: 200,
    saves: [],
    save: () => null,
    read: () => null,
  });
  client = new QueryClient();
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "fetch",
    async (route: string, init?: RequestInit) => await answer(route, init),
  );
});

afterEach(() => {
  onlineManager.setOnline(true);
  toast.dismiss();
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function show(page: React.ReactNode, pathname = "/") {
  return render(
    <PathnameContext value={pathname}>
      <QueryClientProvider client={client}>
        <main>{page}</main>
        <Toaster />
      </QueryClientProvider>
    </PathnameContext>,
  );
}

const home = () =>
  show(
    <>
      <h1>Welcome back</h1>
      <StartingGuideInvitation />
    </>,
  );

const invitation = () => screen.queryByRole("region", { name: TITLE });

const settled = async () => {
  await waitFor(() => {
    expect(
      client.isFetching({ queryKey: ["missionary", "starting-guide"] }),
    ).toBe(0);
    expect(client.isMutating()).toBe(0);
  });
};

describe("AL-2147: the invitation to the starting guide on Home", () => {
  it("names the guide, says it is optional and leads to its one page (AC28-R39-01)", async () => {
    home();
    const region = await screen.findByRole("region", { name: TITLE });
    expect(region.textContent).toContain(NOTE);
    expect(
      within(region)
        .getByRole("link", { name: "Open the guide" })
        .getAttribute("href"),
    ).toBe("/resources/getting-started");
    expect(region.textContent).not.toMatch(
      /\b(complete|done|step \d|%|overdue|required|must)\b/i,
    );
  });

  it("stands on the Home page itself", async () => {
    show(<MissionaryDashboardPage />);
    await expect(
      screen.findByRole("region", { name: TITLE }),
    ).resolves.toBeTruthy();
  });

  it("shows nothing when no guide is offered, or when the person hid it", async () => {
    server.offered = false;
    home();
    await settled();
    expect(invitation()).toBeNull();
    cleanup();
    client.clear();

    server.offered = true;
    server.hidden = true;
    home();
    await settled();
    expect(invitation()).toBeNull();
  });

  it("stays away without a word when the choice can't be read", async () => {
    server.invitationStatus = 503;
    home();
    await settled();
    expect(invitation()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is hidden once the choice is stored, says where the guide is, and hands focus to the page heading (AC28-C41-02)", async () => {
    const held = Promise.withResolvers<Response>();
    server.save = () => held.promise;
    home();
    const region = await screen.findByRole("region", { name: TITLE });
    const hide = within(region).getByRole("button", { name: "Hide" });
    hide.focus();
    fireEvent.click(hide);

    const waiting = await within(region).findByRole("button", {
      name: "Hiding…",
    });

    fireEvent.click(waiting);
    expect(invitation()).not.toBeNull();
    held.resolve(Response.json({ hidden: true }));

    await waitFor(() => expect(invitation()).toBeNull());
    expect(server.saves).toEqual([{ hidden: true }]);
    expect(document.activeElement?.textContent).toBe("Welcome back");
    await expect(screen.findByText("Hidden from Home")).resolves.toBeTruthy();
    expect(
      screen.getByText(
        "The guide stays under Resources. You can show it on Home again from there.",
      ),
    ).toBeTruthy();
  });

  it("comes back with Undo", async () => {
    home();
    const region = await screen.findByRole("region", { name: TITLE });
    fireEvent.click(within(region).getByRole("button", { name: "Hide" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await screen.findByRole("region", { name: TITLE });
    await expect(
      screen.findByText("Shown on Home again"),
    ).resolves.toBeTruthy();
    expect(server.saves).toEqual([{ hidden: true }, { hidden: false }]);
  });

  it("says that Undo is under way while the answer is slow", async () => {
    home();
    const region = await screen.findByRole("region", { name: TITLE });
    fireEvent.click(within(region).getByRole("button", { name: "Hide" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    const held = Promise.withResolvers<Response>();
    server.save = () => held.promise;
    fireEvent.click(undo);
    await expect(
      screen.findByText("Putting it back on Home…"),
    ).resolves.toBeTruthy();
    held.resolve(Response.json({ hidden: false }));
    await expect(
      screen.findByText("Shown on Home again"),
    ).resolves.toBeTruthy();
  });

  it("keeps the saved choice when an older read answers after it", async () => {
    server.hidden = true;
    const saved = Promise.withResolvers<Response>();
    const older = Promise.withResolvers<Response>();
    server.save = () => saved.promise;
    const guide = show(<GettingStartedPage />, "/resources/getting-started");
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() => expect(server.saves).toEqual([{ hidden: false }]));
    guide.unmount();
    server.read = () => older.promise;
    home();
    await waitFor(() =>
      expect(
        client.isFetching({
          queryKey: ["missionary", "starting-guide", "invitation"],
        }),
      ).toBe(1),
    );
    await act(async () => {
      saved.resolve(Response.json({ hidden: false }));
      await saved.promise;
    });
    await screen.findByRole("region", { name: TITLE });
    await act(async () => {
      older.resolve(Response.json({ hidden: true }));
      await older.promise;
    });
    await settled();
    expect(invitation()).not.toBeNull();
  });

  it("asks what is stored when the answer to a save is lost, and goes by that", async () => {
    server.save = () => {
      server.hidden = true;

      return Promise.reject(new TypeError("Failed to fetch"));
    };

    home();
    const region = await screen.findByRole("region", { name: TITLE });
    fireEvent.click(within(region).getByRole("button", { name: "Hide" }));
    await waitFor(() => expect(invitation()).toBeNull());
    await expect(screen.findByText("Hidden from Home")).resolves.toBeTruthy();
    expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
    expect(server.saves).toEqual([{ hidden: true }]);
  });

  it("says at once that nothing is confirmed when the browser is offline", async () => {
    home();
    const region = await screen.findByRole("region", { name: TITLE });
    server.save = () => Promise.reject(new TypeError("Failed to fetch"));
    server.read = () => Promise.reject(new TypeError("Failed to fetch"));
    onlineManager.setOnline(false);
    fireEvent.click(within(region).getByRole("button", { name: "Hide" }));
    await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();
    expect(within(region).getByRole("button", { name: "Hide" })).toBeTruthy();
  });

  it("stays and says so when the choice isn't saved", async () => {
    server.save = () => Promise.resolve(Response.json({}, { status: 503 }));
    home();
    const region = await screen.findByRole("region", { name: TITLE });
    fireEvent.click(within(region).getByRole("button", { name: "Hide" }));
    await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();
    expect(invitation()).not.toBeNull();
    expect(within(region).getByRole("button", { name: "Hide" })).toBeTruthy();
  });
});

describe("AL-2147: showing the guide on Home again, from the guide", () => {
  const choice = async () =>
    await screen.findByRole("switch", { name: "Show this guide on Home" });

  it("turns the invitation off and on, and says who sees the choice", async () => {
    server.hidden = true;
    show(<GettingStartedPage />, "/resources/getting-started");
    const toggle = await choice();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Only you see this choice.")).toBeTruthy();

    for (const shown of [true, false]) {
      await act(async () => {
        fireEvent.click(toggle);
      });
      await settled();
      expect(toggle.getAttribute("aria-checked")).toBe(String(shown));
      expect(server.saves.at(-1)).toEqual({ hidden: !shown });
    }
  });

  it("shows the new choice while it is being saved, and takes no second one", async () => {
    const held = Promise.withResolvers<Response>();
    server.save = () => held.promise;
    show(<GettingStartedPage />, "/resources/getting-started");
    const toggle = await choice();
    await act(async () => {
      fireEvent.click(toggle);
    });
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(toggle.getAttribute("aria-readonly")).toBe("true");
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(server.saves).toEqual([{ hidden: true }]);
    await act(async () => {
      held.resolve(Response.json({ hidden: true }));
      await held.promise;
    });
    await settled();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("goes back to the stored choice when a change isn't saved", async () => {
    server.save = () => Promise.resolve(Response.json({}, { status: 503 }));
    show(<GettingStartedPage />, "/resources/getting-started");
    const toggle = await choice();
    await act(async () => {
      fireEvent.click(toggle);
    });
    await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("keeps the guide readable when the choice can't be read, and says so", async () => {
    server.invitationStatus = 503;
    show(<GettingStartedPage />, "/resources/getting-started");
    await expect(screen.findByText("Take a day off.")).resolves.toBeTruthy();
    await expect(
      screen.findByText(
        "We couldn’t check whether this guide shows on Home. Reload the page to try again.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

describe("AL-2147: the guide among the help entries of the account menu", () => {
  const openMenu = async () => {
    show(
      <AppShell role="missionary">
        <p>Page</p>
      </AppShell>,
    );
    fireEvent.click(await screen.findByTestId("account-menu"));

    return await screen.findByRole("menu");
  };

  it("leads to the same page, hidden from Home or not (AC28-C41-03)", async () => {
    server.hidden = true;
    const menu = await openMenu();

    const entry = await within(menu).findByRole("menuitem", {
      name: "Getting started",
    });

    expect(entry.getAttribute("href")).toBe("/resources/getting-started");
  });

  it("isn't there when no guide is offered", async () => {
    server.offered = false;
    const menu = await openMenu();
    await settled();
    expect(
      within(menu).getByRole("menuitem", { name: "About this app" }),
    ).toBeTruthy();
    expect(
      within(menu).queryByRole("menuitem", { name: "Getting started" }),
    ).toBeNull();
  });
});
