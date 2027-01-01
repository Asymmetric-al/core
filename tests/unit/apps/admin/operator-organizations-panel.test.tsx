// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { OperatorOrganizationsPanel } from "../../../../apps/admin/app/(operator)/operator/operator-organizations-panel";
import { NOT_CONFIRMED } from "../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import { forgetUnconfirmedWrites } from "../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const HOPE = "00000000-0000-4000-8000-0000000000a1";
const GRACE = "00000000-0000-4000-8000-0000000000b2";
const OPERATOR = "00000000-0000-4000-9000-0000000000f1";

type Status = "active" | "suspended" | "closed";

interface Row {
  id: string;
  name: string;
  slug: string;
  status: Status;
}

const read = vi.fn<(search: string) => Response | Promise<Response>>();

const write =
  vi.fn<(tenantId: string, body: unknown) => Response | Promise<Response>>();

const checkSession = vi.fn<() => void>();

function row(id: string, name: string, slug: string, status: Status): Row {
  return { id, name, slug, status };
}

function rows(...organizations: Row[]) {
  return Response.json({ organizations, more: false });
}

const hope = (status: Status) =>
  row(HOPE, "Hope Missions", "hope-missions", status);

function changed(from: Status, to: Status) {
  return Response.json({
    tenantId: HOPE,
    previousStatus: from,
    status: to,
    changed: from !== to,
    updatedAt: "2026-12-09T10:00:00+00:00",
  });
}

function refusal(status: number, code: string, error: string) {
  return Response.json({ error, code, requestId: "r-1" }, { status });
}

beforeEach(() => {
  read.mockReset();
  write.mockReset();
  checkSession.mockReset();
  vi.stubGlobal("fetch", async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(z.string().parse(input), "https://ops.example");

    const target = /^\/api\/operator\/tenants\/([^/]+)\/status$/.exec(
      url.pathname,
    );

    if (init.method === "POST" && target?.[1]) {
      const answer = await write(
        target[1],
        JSON.parse(z.string().parse(init.body)),
      );

      return answer.clone();
    }

    if (init.method === "GET" && url.pathname === "/api/operator/tenants") {
      const answer = await read(url.searchParams.get("search") ?? "");

      return answer.clone();
    }

    throw new Error(`Unexpected request ${init.method} ${url.pathname}`);
  });
});

afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
  vi.unstubAllGlobals();
});

function show() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <OperatorOrganizationsPanel onCheckSession={checkSession} />
    </QueryClientProvider>,
  );
}

const item = (name: string) => screen.findByRole("listitem", { name });

async function open(action: string, name = "Hope Missions") {
  fireEvent.click(
    await screen.findByRole("button", { name: `${action} ${name}` }),
  );

  return await screen.findByRole("alertdialog");
}

function give(dialog: HTMLElement, label: RegExp, value: string) {
  fireEvent.change(within(dialog).getByLabelText(label), {
    target: { value },
  });
}

function confirm(dialog: HTMLElement, action: string) {
  fireEvent.click(within(dialog).getByRole("button", { name: action }));
}

describe("AL-2683 WP10 FR-84: the operators' organizations", () => {
  it("shows a skeleton, then each organization with its live status and only the changes that status allows", async () => {
    const answer = Promise.withResolvers<Response>();
    read.mockReturnValue(answer.promise);
    const { container } = show();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();

    answer.resolve(
      rows(
        hope("active"),
        row(GRACE, "Grace Relief", "grace-relief", "suspended"),
        row(OPERATOR, "Old Mission", "old-mission", "closed"),
      ),
    );

    const actions = async (name: string) =>
      within(await item(name))
        .queryAllByRole("button")
        .map((button) => button.textContent);

    await expect(actions("Hope Missions")).resolves.toEqual([
      "Suspend",
      "Close",
    ]);
    await expect(actions("Grace Relief")).resolves.toEqual([
      "Reactivate",
      "Close",
    ]);
    await expect(actions("Old Mission")).resolves.toEqual([]);
    expect(
      within(await item("Hope Missions")).getByText("Active"),
    ).toBeTruthy();
    expect(
      within(await item("Grace Relief")).getByText("Suspended"),
    ).toBeTruthy();
    expect(within(await item("Old Mission")).getByText("Closed")).toBeTruthy();
  });

  it("says when there are no organizations, when a search finds none, and when more match than are shown", async () => {
    read.mockImplementation((search) =>
      search === "hope"
        ? Response.json({ organizations: [hope("active")], more: true })
        : rows(),
    );
    show();
    await screen.findByText("There are no organizations yet.");

    const search = (value: string) => {
      fireEvent.change(screen.getByLabelText("Find an organization"), {
        target: { value },
      });
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
    };

    search("nothing");
    await screen.findByText("No organization matches “nothing”.");
    search(" hope ");
    await item("Hope Missions");
    expect(screen.getByText(/more organizations match/i)).toBeTruthy();
    expect(read).toHaveBeenLastCalledWith("hope");
  });

  it("shows no status history, reason or actor, even if an answer carries them", async () => {
    const withHistory = {
      ...hope("suspended"),
      history: [
        {
          id: "00000000-0000-4000-8000-0000000000e1",
          from: "active",
          to: "suspended",
          reason: "Billing hold",
          changedBy: OPERATOR,
          changedAt: "2026-12-09T10:00:00+00:00",
        },
      ],
    };

    read.mockResolvedValue(rows(withHistory));
    show();

    const shown = await item("Hope Missions");

    expect(
      within(shown)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Reactivate", "Close"]);
    expect(shown.textContent).not.toContain("Billing hold");
    expect(shown.textContent).not.toContain(OPERATOR);
  });

  it("suspends with a reason after saying what stops and what does not, then reads the status again", async () => {
    read.mockReturnValue(rows(hope("active")));
    write.mockResolvedValue(changed("active", "suspended"));
    show();
    const dialog = await open("Suspend");
    expect(dialog.textContent).toMatch(/public website/i);
    expect(dialog.textContent).toMatch(/staff and missionaries lose access/i);
    expect(dialog.textContent).toMatch(/no new gift can start/i);
    expect(dialog.textContent).toMatch(
      /monthly gifts already running are not stopped/i,
    );

    give(dialog, /^reason/i, "  Billing hold  ");
    read.mockReturnValue(rows(hope("suspended")));
    confirm(dialog, "Suspend organization");

    await screen.findByText("Hope Missions is suspended.");
    expect(write.mock.calls).toEqual([
      [HOPE, { status: "suspended", reason: "Billing hold" }],
    ]);
    await screen.findByRole("button", { name: "Reactivate Hope Missions" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Organizations"),
    );
  });

  it("asks for a reason of 1 to 500 characters and sends nothing without one", async () => {
    read.mockResolvedValue(rows(hope("active")));
    show();
    const dialog = await open("Suspend");
    give(dialog, /^reason/i, "   ");
    confirm(dialog, "Suspend organization");
    await within(dialog).findByText("Enter a reason.");
    const reason = within(dialog).getByLabelText(/^reason/i);
    expect(reason.getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(reason));

    give(dialog, /^reason/i, "x".repeat(501));
    await within(dialog).findByText("Use 500 characters or fewer.");
    confirm(dialog, "Suspend organization");
    expect(write).not.toHaveBeenCalled();
  });

  it("reactivates a suspended organization with a reason", async () => {
    read.mockReturnValue(rows(hope("suspended")));
    write.mockResolvedValue(changed("suspended", "active"));
    show();
    const dialog = await open("Reactivate");
    expect(dialog.textContent).toMatch(/get their access back/i);
    give(dialog, /^reason/i, "Paid");
    confirm(dialog, "Reactivate organization");
    await screen.findByText("Hope Missions is active.");
    expect(write.mock.calls).toEqual([
      [HOPE, { status: "active", reason: "Paid" }],
    ]);
  });

  it("closes only after the exact slug is typed, and says closing is permanent", async () => {
    read.mockReturnValue(rows(hope("active")));
    write.mockResolvedValue(changed("active", "closed"));
    show();
    const dialog = await open("Close");
    expect(dialog.textContent).toMatch(/closing is permanent/i);
    expect(dialog.textContent).toMatch(/suspend it first/i);
    give(dialog, /^reason/i, "Offboarded");

    for (const wrong of ["", "hope", "Hope-Missions"]) {
      give(dialog, /^type hope-missions/i, wrong);
      confirm(dialog, "Close permanently");
      await within(dialog).findByText("Type hope-missions exactly.");
    }

    expect(write).not.toHaveBeenCalled();
    give(dialog, /^type hope-missions/i, "hope-missions");
    read.mockReturnValue(rows(hope("closed")));
    confirm(dialog, "Close permanently");
    await screen.findByText("Hope Missions is closed.");
    expect(write.mock.calls).toEqual([
      [HOPE, { status: "closed", reason: "Offboarded" }],
    ]);
  });

  it("sends one request for two quick confirmations, and holds the dialog open while it runs", async () => {
    const answer = Promise.withResolvers<Response>();
    read.mockReturnValue(rows(hope("active")));
    write.mockReturnValue(answer.promise);
    show();
    const dialog = await open("Suspend");
    give(dialog, /^reason/i, "Billing hold");
    confirm(dialog, "Suspend organization");
    confirm(dialog, "Suspend organization");
    await within(dialog).findByRole("button", { name: "Suspending…" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).not.toBeNull();
    answer.resolve(changed("active", "suspended"));
    await screen.findByText("Hope Missions is suspended.");
    expect(write).toHaveBeenCalledOnce();
  });

  it("sends nothing on Cancel and gives the focus back", async () => {
    read.mockResolvedValue(rows(hope("active")));
    show();

    const trigger = await screen.findByRole("button", {
      name: "Suspend Hope Missions",
    });

    trigger.focus();
    const dialog = await open("Suspend");
    confirm(dialog, "Cancel");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(write).not.toHaveBeenCalled();
  });

  it("says nothing changed when the organization already had the status", async () => {
    read.mockReturnValue(rows(hope("active")));
    write.mockResolvedValue(changed("suspended", "suspended"));
    show();
    const dialog = await open("Suspend");
    give(dialog, /^reason/i, "Billing hold");
    confirm(dialog, "Suspend organization");
    await screen.findByText(
      "Hope Missions was already suspended. Nothing changed.",
    );
    expect(write).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "TENANT_HAS_ACTIVE_OBLIGATIONS",
      "Organization cannot be closed while active commitments or pending financial obligations remain.",
    ],
    [
      "TENANT_CLOSED_IS_TERMINAL",
      "A closed organization cannot transition to another status.",
    ],
  ])(
    "keeps the dialog and the typed reason on the refusal %s, and reads the list again",
    async (code, error) => {
      read.mockReturnValue(rows(hope("suspended")));
      write.mockResolvedValue(refusal(409, code, error));
      show();
      const dialog = await open("Close");
      give(dialog, /^reason/i, "Offboarded");
      give(dialog, /^type hope-missions/i, "hope-missions");
      confirm(dialog, "Close permanently");
      await within(dialog).findByText(error);
      expect(within(dialog).getByLabelText(/^reason/i)).toHaveProperty(
        "value",
        "Offboarded",
      );
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    },
  );

  it.each([
    [403, "FORBIDDEN"],
    [401, "UNAUTHENTICATED"],
  ])(
    "on a %i sends the operator to the second-factor check instead of retrying",
    async (status, code) => {
      read.mockReturnValue(rows(hope("active")));
      write.mockResolvedValue(refusal(status, code, "Second factor required."));
      show();
      const dialog = await open("Suspend");
      give(dialog, /^reason/i, "Billing hold");
      confirm(dialog, "Suspend organization");
      await within(dialog).findByText(/session isn’t verified/i);
      confirm(dialog, "Check my session");
      expect(checkSession).toHaveBeenCalledOnce();
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    },
  );

  it.each([401, 403, 404])(
    "shows no organization when the list answers %i, and offers the session check",
    async (status) => {
      read.mockReturnValue(new Response(null, { status }));
      show();
      await screen.findByText(/session isn’t verified/i);
      expect(screen.queryByRole("listitem")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Check my session" }));
      expect(checkSession).toHaveBeenCalledOnce();
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    },
  );

  it("offers to read the list again after a failure", async () => {
    read.mockImplementationOnce(() => {
      throw new TypeError("offline");
    });
    read.mockReturnValue(rows(hope("active")));
    show();
    fireEvent.click(
      await screen.findByRole("button", { name: "Read the list again" }),
    );
    await item("Hope Missions");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "the network fails",
      () => {
        throw new TypeError("offline");
      },
    ],
    [
      "the route answers 500",
      () => refusal(500, "INTERNAL_ERROR", "Failed to update."),
    ],
    [
      "the route answers 503",
      () => refusal(503, "UNAVAILABLE", "Temporarily unavailable."),
    ],
  ])(
    "holds the organization until the stored status is read when %s",
    async (_case, answer) => {
      const stored = Promise.withResolvers<Response>();
      read.mockReturnValueOnce(rows(hope("active")));
      read.mockReturnValueOnce(stored.promise);
      read.mockReturnValue(rows(hope("closed")));
      write.mockImplementation(answer);
      show();
      const dialog = await open("Close");
      give(dialog, /^reason/i, "Offboarded");
      give(dialog, /^type hope-missions/i, "hope-missions");
      confirm(dialog, "Close permanently");

      await screen.findByText("The status change may have been made");
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      const held = await item("Hope Missions");
      expect(within(held).getByText(NOT_CONFIRMED)).toBeTruthy();

      for (const button of within(held).getAllByRole("button")) {
        expect(button).toHaveProperty("disabled", true);
      }

      stored.resolve(rows(hope("closed")));
      await screen.findByText("Hope Missions is closed now.");
      expect(
        screen.queryByText("The status change may have been made"),
      ).toBeNull();
      expect(write).toHaveBeenCalledOnce();
    },
  );

  it("does not release a held organization using another search's cached result", async () => {
    const recovery = Promise.withResolvers<Response>();
    const unfilteredReload = Promise.withResolvers<Response>();
    const searchReload = Promise.withResolvers<Response>();
    let unfilteredCalls = 0;
    let hopeSearchCalls = 0;

    read.mockImplementation((search) => {
      if (search === "") {
        unfilteredCalls += 1;

        return unfilteredCalls === 1
          ? rows(
              hope("active"),
              row(GRACE, "Grace Relief", "grace-relief", "active"),
            )
          : unfilteredReload.promise;
      }

      if (search === "hope") {
        hopeSearchCalls += 1;

        return hopeSearchCalls === 1
          ? rows(hope("active"))
          : searchReload.promise;
      }

      if (search === HOPE) {
        return recovery.promise;
      }

      return rows();
    });

    write.mockImplementation(() => {
      throw new TypeError("offline");
    });

    show();
    await item("Hope Missions");

    fireEvent.change(screen.getByLabelText("Find an organization"), {
      target: { value: "hope" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(read).toHaveBeenCalledWith("hope"));

    const dialog = await open("Suspend");
    give(dialog, /^reason/i, "Billing hold");
    confirm(dialog, "Suspend organization");

    await screen.findByText("The status change may have been made");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    fireEvent.change(screen.getByLabelText("Find an organization"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(unfilteredCalls).toBe(2));

    searchReload.resolve(rows(hope("suspended")));
    await Promise.resolve();

    expect(screen.queryByText("Hope Missions is active now.")).toBeNull();
    expect(
      screen.getByText("The status change may have been made"),
    ).toBeTruthy();

    const stillHeld = await item("Hope Missions");
    expect(within(stillHeld).getByText(NOT_CONFIRMED)).toBeTruthy();

    for (const button of within(stillHeld).getAllByRole("button")) {
      expect(button).toHaveProperty("disabled", true);
    }

    recovery.resolve(rows(hope("suspended")));
    await screen.findByText("Hope Missions is suspended now.");
    expect(
      screen.queryByText("The status change may have been made"),
    ).toBeNull();
    expect(read).toHaveBeenCalledWith(HOPE);

    const updatedBeforeReload = await item("Hope Missions");
    expect(within(updatedBeforeReload).getByText("Suspended")).toBeTruthy();
    expect(
      within(updatedBeforeReload).queryByRole("button", {
        name: "Suspend Hope Missions",
      }),
    ).toBeNull();
    expect(
      within(updatedBeforeReload).getByRole("button", {
        name: "Reactivate Hope Missions",
      }),
    ).toBeTruthy();

    unfilteredReload.resolve(
      rows(
        hope("suspended"),
        row(GRACE, "Grace Relief", "grace-relief", "active"),
      ),
    );
    await screen.findByRole("button", { name: "Reactivate Hope Missions" });
  });
});
