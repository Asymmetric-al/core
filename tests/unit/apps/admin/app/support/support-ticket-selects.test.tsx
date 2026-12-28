// @vitest-environment jsdom

import "next/dist/server/node-environment-baseline";
import { supportSession, supportTenant } from "../../support-session";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { resolveAsyncElement } from "../../../../helpers/resolve-async-element";
import { NewTicketForm } from "../../../../../../apps/admin/app/(app)/support/tickets/new/new-ticket-form";
import NewSupportTicketPage from "../../../../../../apps/admin/app/(app)/support/tickets/new/page";
import SupportTicketsPage from "../../../../../../apps/admin/app/(app)/support/tickets/page";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const contacts = [
  { id: "contact-1", name: "Ada Lovelace", email: "ada@example.test" },
];

const queues = [
  {
    id: "donor_care" as const,
    label: "Donor Care",
    description: "Giving support",
  },
];

const defaults = {
  contact: "",
  queueId: "",
  priority: "normal",
  subject: "",
  summary: "",
};

function ticketBody(
  id: string,
  fields: { status?: string; subject?: string } = {},
) {
  return {
    id,
    subject: "Receipt help",
    contactId: "contact-1",
    contactEmail: "ada@example.test",
    contactEmailSnapshot: "ada@example.test",
    contactName: "Ada Lovelace",
    contactNameSnapshot: "Ada Lovelace",
    queueId: "donor_care",
    status: "open",
    priority: "urgent",
    channel: "form",
    updatedAt: "2026-12-06T00:00:00.000Z",
    summary: "Please resend the receipt.",
    tags: [],
    ...fields,
  };
}

function created(
  id: string,
  fields: { status?: string; subject?: string } = {},
) {
  return Response.json(ticketBody(id, fields), { status: 201 });
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  if (!("scrollIntoView" in Element.prototype)) {
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
  }
});

afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

function getForm(container: HTMLElement) {
  const form = container.querySelector("form");

  if (!form) {
    throw new Error("Form was not rendered");
  }

  return form;
}

function intake() {
  return getForm(
    render(<NewTicketForm contacts={contacts} queues={queues} />).container,
  );
}

test("links each missing intake field to its own error", () => {
  const form = intake();
  fireEvent.submit(form);

  for (const [name, message] of [
    ["Contact", "Choose a contact."],
    ["Subject", "Enter a subject."],
    ["Support track", "Choose a support track."],
    ["Summary", "Enter a summary."],
  ] satisfies [string, string][]) {
    const control =
      name === "Contact" || name === "Support track"
        ? screen.getByRole("combobox", { name })
        : screen.getByLabelText(name);

    expect(control.getAttribute("aria-invalid")).toBe("true");
    const description = control.getAttribute("aria-describedby");
    assert.isNotNull(description);
    expect(document.querySelector(`[id="${description}"]`)?.textContent).toBe(
      message,
    );
  }
});

async function choose(name: string, value: string, label: string) {
  const control = screen.getByRole("combobox", { name });

  // Native <select> fallback from before these controls moved to Base UI
  // Select; the intake form and ticket filters now take the path below.
  if (control instanceof HTMLSelectElement) {
    fireEvent.change(control, { target: { value } });

    return;
  }

  fireEvent.mouseDown(control);

  const option = await screen.findByRole("option", {
    name: label,
  });

  fireEvent.pointerDown(option, { pointerType: "mouse", buttons: 1 });
  fireEvent.click(option);
}

async function fillIntake() {
  await choose("Contact", "contact-1", "Ada Lovelace");
  await choose("Support track", "donor_care", "Donor Care");
  await choose("Priority", "urgent", "Urgent");
  fireEvent.change(screen.getByLabelText("Subject"), {
    target: { value: "  Receipt help  " },
  });
  fireEvent.change(screen.getByLabelText("Summary"), {
    target: { value: "  Please resend the receipt.  " },
  });
}

describe("support ticket intake", () => {
  it("keeps the three track descriptions without repeating the routing instructions", async () => {
    const session = supportSession((request) => {
      assert.equal(request.method, "GET");
      assert.equal(new URL(request.url).pathname, "/rest/v1/support_contacts");

      return Response.json([]);
    });

    await session.inRequest(
      session.request("/support/tickets/new"),
      async () => {
        render(await resolveAsyncElement(NewSupportTicketPage()));

        return new Response(null);
      },
    );

    expect(
      screen.getByRole("heading", { name: "New support ticket" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: "Support track" }),
    ).toBeTruthy();
    expect(screen.getByText(/giving, receipts/i)).toBeTruthy();
    expect(screen.getByText(/candidate, church partner/i)).toBeTruthy();
    expect(
      screen.getByText(/requests from current missionaries/i),
    ).toBeTruthy();
    expect(
      screen.queryAllByText(
        /ticket intake|route .*support track|route the first touch/i,
      ),
    ).toHaveLength(0);
  });

  it("offers Someone new alongside saved contacts and never posts its sentinel as a contact id", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(created("ticket-new"));

    vi.stubGlobal("fetch", fetchMock);
    const form = intake();
    await choose("Contact", "new-contact", "Someone new");
    fireEvent.submit(form);
    const email = screen.getByLabelText("Contact email");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    const description = email.getAttribute("aria-describedby");
    assert.isNotNull(description);
    expect(document.querySelector(`[id="${description}"]`)?.textContent).toBe(
      "Enter a valid contact email.",
    );
    fireEvent.change(screen.getByLabelText("Contact name"), {
      target: { value: "Grace Hopper" },
    });
    fireEvent.change(email, { target: { value: "grace@example.test" } });
    expect(email.getAttribute("aria-invalid")).toBe("false");
    await choose("Support track", "donor_care", "Donor Care");
    fireEvent.change(screen.getByLabelText("Subject"), {
      target: { value: "Receipt help" },
    });
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Please resend it." },
    });
    fireEvent.submit(form);
    await screen.findByRole("link", { name: "View ticket" });
    const body = fetchMock.mock.calls[0]?.[1]?.body;
    expect(JSON.parse(z.string().parse(body))).not.toHaveProperty("contactId");
    expect(screen.queryByLabelText("Contact name")).toBeNull();
    expect(new FormData(form).get("contact")).toBe("");
  });

  it("asks for name and email when there are no saved contacts and creates a snapshot-only ticket", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(created("ticket-new"));

    vi.stubGlobal("fetch", fetchMock);

    const form = getForm(
      render(<NewTicketForm contacts={[]} queues={queues} />).container,
    );

    expect(screen.queryByRole("combobox", { name: "Contact" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Contact name"), {
      target: { value: "  Grace Hopper  " },
    });
    fireEvent.change(screen.getByLabelText("Contact email"), {
      target: { value: "grace@example.test" },
    });
    await choose("Support track", "donor_care", "Donor Care");
    fireEvent.change(screen.getByLabelText("Subject"), {
      target: { value: "Receipt help" },
    });
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Please resend it." },
    });
    fireEvent.submit(form);
    await expect(
      screen.findByRole("link", { name: "View ticket" }),
    ).resolves.toHaveProperty("pathname", "/support/tickets/ticket-new");
    const body = fetchMock.mock.calls[0]?.[1]?.body;
    expect(JSON.parse(z.string().parse(body))).toEqual({
      contactName: "Grace Hopper",
      contactEmail: "grace@example.test",
      queueId: "donor_care",
      priority: "normal",
      subject: "Receipt help",
      summary: "Please resend it.",
    });
  });

  it("names shared selectors and serializes required placeholders/default priority", () => {
    const form = intake();

    for (const name of ["Contact", "Support track", "Priority"]) {
      expect(screen.getByRole("combobox", { name }).tagName).toBe("BUTTON");
    }

    expect(Object.fromEntries(new FormData(form))).toEqual(defaults);
    expect(form.checkValidity()).toBe(false);
  });

  it("submits once while pending and resets all controls after success", async () => {
    const { promise: pending, resolve: finish } =
      Promise.withResolvers<Response>();

    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => pending);
    vi.stubGlobal("fetch", fetchMock);
    const form = intake();
    await fillIntake();
    expect(form.checkValidity()).toBe(true);
    const submit = screen.getByRole("button", { name: "Create ticket" });
    submit.focus();
    act(() => {
      form.requestSubmit();
      form.requestSubmit();
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/admin/support/tickets");
    const body = init?.body;
    expect(JSON.parse(z.string().parse(body))).toEqual({
      contactId: "contact-1",
      contactEmail: "ada@example.test",
      contactName: "Ada Lovelace",
      queueId: "donor_care",
      priority: "urgent",
      subject: "Receipt help",
      summary: "Please resend the receipt.",
    });
    expect(submit.hasAttribute("disabled")).toBe(true);
    expect(submit.getAttribute("aria-disabled")).not.toBe("true");
    await act(async () => finish(created("ticket-1")));
    expect(screen.getByText("Created ticket ticket-1")).toBeTruthy();
    expect(screen.queryByText("Unable to create support ticket.")).toBeNull();
    expect(Object.fromEntries(new FormData(form))).toEqual(defaults);
    expect(
      screen.getByRole("combobox", { name: "Contact" }).textContent,
    ).toContain("Select contact");
    expect(
      screen.getByRole("combobox", { name: "Priority" }).textContent,
    ).toContain("Normal");
  });

  it("retains selections on failure and permits retry", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ error: "Try again" }, { status: 400 }),
      )
      .mockResolvedValueOnce(created("ticket-2"));

    vi.stubGlobal("fetch", fetchMock);
    const form = intake();
    await fillIntake();
    fireEvent.submit(form);
    await expect(screen.findByText("Try again")).resolves.toBeTruthy();
    expect(new FormData(form).get("contact")).toBe("contact-1");
    expect(new FormData(form).get("priority")).toBe("urgent");
    fireEvent.submit(form);
    await expect(
      screen.findByText("Created ticket ticket-2"),
    ).resolves.toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("The new ticket form reads the create's answer through its route's schema, and an unknown outcome holds Create (rule A)", () => {
  async function submitAnswered(answer: () => Promise<Response>) {
    const fetchMock = vi.fn<typeof fetch>(answer);
    vi.stubGlobal("fetch", fetchMock);
    const form = intake();
    await fillIntake();
    fireEvent.submit(form);

    return { fetchMock, form };
  }

  async function expectCreateHeld(form: HTMLFormElement) {
    const warning = await screen.findByRole("alert");
    expect(
      warning.textContent?.match(/the ticket may have been created/gi),
    ).toHaveLength(1);
    expect(warning.textContent).toContain(
      "Check the ticket list before trying again.",
    );
    expect(
      screen.getByRole("link", { name: "View tickets" }).getAttribute("href"),
    ).toBe("/support/tickets");
    expect(screen.queryByText(/^Created ticket/)).toBeNull();
    expect(screen.queryByText("Unable to create support ticket.")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Create ticket" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(new FormData(form).get("subject")).toBe("  Receipt help  ");
    fireEvent.submit(form);
  }

  it("says a ticket may have been created when the answer is of the wrong shape", async () => {
    const { fetchMock, form } = await submitAnswered(async () =>
      Response.json({ id: 7 }, { status: 201 }),
    );

    await expectCreateHeld(form);
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  });

  it("says the same of a ticket status this screen does not know", async () => {
    const { fetchMock, form } = await submitAnswered(async () =>
      created("ticket-9", { status: "archived" }),
    );

    await expectCreateHeld(form);
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  });

  it("says the same when the route fails with a 5xx", async () => {
    const { fetchMock, form } = await submitAnswered(async () =>
      Response.json(
        { error: "The ticket couldn’t be saved. Try again." },
        { status: 500 },
      ),
    );

    await expectCreateHeld(form);
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  });

  it("says the same when the request threw after it was sent", async () => {
    const { fetchMock, form } = await submitAnswered(async () => {
      throw new TypeError("Failed to fetch");
    });

    await expectCreateHeld(form);
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  });

  it("shows a refusal in the screen's own words when the route's are not text, and leaves Create available", async () => {
    const { fetchMock, form } = await submitAnswered(async () =>
      Response.json({ error: { code: "invalid" } }, { status: 422 }),
    );

    await expect(
      screen.findByText("Unable to create support ticket."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/the ticket may have been created/i)).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Create ticket" })
        .hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.submit(form);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("an unconfirmed ticket create stays held until a read of the support tickets says what is stored, and never quietly becomes two (note 6)", () => {
  function serve(reads: (() => Promise<Response>)[]) {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        throw new TypeError("Failed to fetch");
      }

      const next = reads.length > 1 ? reads.shift() : reads[0];
      assert.isDefined(next);

      return await next();
    });

    vi.stubGlobal("fetch", fetchMock);

    return {
      posts: () =>
        fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")
          .length,
    };
  }

  function heldRead() {
    const { promise, resolve: answer } = Promise.withResolvers<Response>();

    return { read: () => promise, answer };
  }

  it("reads the tickets at once and, when a stored ticket matches, links it and offers only Create another anyway", async () => {
    const routes = serve([async () => Response.json([ticketBody("ticket-7")])]);
    const form = intake();
    await fillIntake();
    fireEvent.submit(form);

    await expect(
      screen.findByText("A stored ticket matches this one: ticket-7."),
    ).resolves.toBeTruthy();
    expect(screen.getByRole("link", { name: "View ticket" })).toHaveProperty(
      "pathname",
      "/support/tickets/ticket-7",
    );
    expect(screen.queryByRole("button", { name: "Create ticket" })).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Create another anyway" }),
    );
    await waitFor(() => expect(routes.posts()).toBe(2));
  });

  it("says when the read finds no such ticket, and offers Create again", async () => {
    serve([
      async () =>
        Response.json([ticketBody("ticket-8", { subject: "Another subject" })]),
    ]);
    const form = intake();
    await fillIntake();
    fireEvent.submit(form);

    await expect(
      screen.findByText("No stored ticket matches this one."),
    ).resolves.toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Create ticket" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("reloads the ticket list without resubmitting the draft after a failed check", async () => {
    const routes = serve([
      async () => Response.json({ error: "Unavailable" }, { status: 503 }),
      async () => Response.json([ticketBody("ticket-8")]),
    ]);

    const form = intake();
    await fillIntake();
    fireEvent.submit(form);

    const reload = await screen.findByRole("button", {
      name: "Reload ticket list",
    });

    expect(screen.getByText("We couldn’t load the ticket list.")).toBeTruthy();
    fireEvent.click(reload);

    await expect(
      screen.findByRole("link", { name: "View ticket" }),
    ).resolves.toHaveProperty("pathname", "/support/tickets/ticket-8");
    expect(new FormData(form).get("subject")).toBe("  Receipt help  ");
    expect(routes.posts()).toBe(1);
  });

  it("keeps Create held when the form is left and opened again before any read succeeded, and reads again there", async () => {
    const second = heldRead();
    serve([
      async () => Response.json({ error: "Unavailable" }, { status: 503 }),
      second.read,
    ]);
    const first = render(<NewTicketForm contacts={contacts} queues={queues} />);
    await fillIntake();
    fireEvent.submit(getForm(first.container));
    await expect(
      screen.findByText("We couldn’t load the ticket list."),
    ).resolves.toBeTruthy();
    first.unmount();

    render(<NewTicketForm contacts={contacts} queues={queues} />);

    expect(screen.getByText(/the ticket may have been created/i)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Create ticket" })
        .hasAttribute("disabled"),
    ).toBe(true);
    await act(async () => second.answer(Response.json([])));
    await expect(
      screen.findByText("No stored ticket matches this one."),
    ).resolves.toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Create ticket" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
});

const ticketSearch = z.object({
  p_term: z.string().optional(),
  p_queue_id: z.string().optional(),
  p_status: z.string().optional(),
});

async function ticketsPage(props: Parameters<typeof SupportTicketsPage>[0]) {
  let sent = Promise.resolve("{}");

  const session = supportSession((request) => {
    const url = new URL(request.url);
    const searched = url.pathname === "/rest/v1/rpc/search_support_tickets";
    assert.equal(request.method, searched ? "POST" : "GET");
    assert.equal(url.searchParams.get("tenant_id"), `eq.${supportTenant}`);
    assert.equal(
      request.headers.get("x-asym-assignment"),
      "00000000-0000-4000-8000-000000000001",
    );

    if (searched) {
      sent = request.text();
    } else {
      assert.equal(url.pathname, "/rest/v1/support_contacts");
    }

    return Response.json([]);
  });

  let page: React.ReactNode;
  await session.inRequest(session.request("/support/tickets"), async () => {
    page = await SupportTicketsPage(props);

    return new Response(null);
  });
  assert.isDefined(page);
  const { queueId, status, search } = (await props.searchParams) ?? {};
  assert.deepEqual(
    ticketSearch.parse(JSON.parse(await sent)),
    search === undefined
      ? {}
      : { p_term: search, p_queue_id: queueId, p_status: status },
  );

  return await page;
}

describe("support ticket server GET filters", () => {
  it("preserves names and URL defaults, then serializes explicit All choices", async () => {
    const form = getForm(
      render(
        await ticketsPage({
          searchParams: Promise.resolve({
            queueId: "donor_care",
            status: "waiting",
            search: "receipt",
          }),
        }),
      ).container,
    );

    expect(form.method).toBe("get");
    expect(Object.fromEntries(new FormData(form))).toEqual({
      queueId: "donor_care",
      status: "waiting",
      search: "receipt",
    });
    expect(
      screen.getByRole("combobox", { name: "Support track" }).tagName,
    ).toBe("BUTTON");
    await choose("Support track", "", "All tracks");
    await choose("Status", "", "All statuses");
    expect(Object.fromEntries(new FormData(form))).toEqual({
      queueId: "",
      status: "",
      search: "receipt",
    });
  });

  it("matches the native All fallback for unknown filter defaults", async () => {
    const form = getForm(
      render(
        await ticketsPage({
          searchParams: Promise.resolve({
            queueId: "removed",
            status: "unknown",
          }),
        }),
      ).container,
    );

    expect(new FormData(form).get("queueId")).toBe("");
    expect(new FormData(form).get("status")).toBe("");
  });
});
