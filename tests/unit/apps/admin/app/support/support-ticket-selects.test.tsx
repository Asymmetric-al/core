// @vitest-environment jsdom

import { supportHubReadModel } from "@asym/database/collections/support-workspace";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// eslint-disable-next-line no-restricted-imports -- AL-1894: Verify the real intake names, payload, reset, and pending contract.
import { NewTicketForm } from "../../../../../../apps/admin/app/(app)/support/tickets/new/new-ticket-form";
// eslint-disable-next-line no-restricted-imports -- AL-1894: Verify server-rendered GET controls preserve form submission semantics.
import SupportTicketsPage from "../../../../../../apps/admin/app/(app)/support/tickets/page";
import { READ_FAILED_TOO } from "../../../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const { loadTicketList } = vi.hoisted(() => ({ loadTicketList: vi.fn() }));
vi.mock("@asym/api/admin/support/loaders", () => ({
  loadSupportTicketList: loadTicketList,
}));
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
function ticketBody(id: string, fields: Record<string, unknown> = {}) {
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
function created(id: string, fields: Record<string, unknown> = {}) {
  return Response.json(ticketBody(id, fields), { status: 201 });
}
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  loadTicketList.mockResolvedValue({
    ...supportHubReadModel,
    tickets: [],
    queues,
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function getForm(container: HTMLElement) {
  const form = container.querySelector("form");
  if (!form) throw new Error("Form was not rendered");
  return form;
}
function intake() {
  return getForm(
    render(<NewTicketForm contacts={contacts} queues={queues} />).container,
  );
}
it("links each missing intake field to its own error", () => {
  const form = intake();
  fireEvent.submit(form);
  for (const [name, message] of [
    ["Contact", "Choose a contact."],
    ["Subject", "Enter a subject."],
    ["Support track", "Choose a support track."],
    ["Summary", "Enter a summary."],
  ]) {
    const control =
      name === "Contact" || name === "Support track"
        ? screen.getByRole("combobox", { name, exact: true })
        : screen.getByLabelText(name);
    expect(control.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(control.getAttribute("aria-describedby")!)
        ?.textContent,
    ).toBe(message);
  }
});
async function choose(name: string, value: string, label: string) {
  const control = screen.getByRole("combobox", { name, exact: true });
  // Native <select> fallback from before these controls moved to Base UI
  // Select; the intake form and ticket filters now take the path below.
  if (control instanceof HTMLSelectElement) {
    fireEvent.change(control, { target: { value } });
    return;
  }
  fireEvent.mouseDown(control);
  const option = await screen.findByRole("option", {
    name: label,
    exact: true,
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
  it("offers Someone new alongside saved contacts and never posts its sentinel as a contact id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(created("ticket-new"));
    vi.stubGlobal("fetch", fetchMock);
    const form = intake();
    await choose("Contact", "new-contact", "Someone new");
    fireEvent.submit(form);
    const email = screen.getByLabelText("Contact email");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(email.getAttribute("aria-describedby")!)
        ?.textContent,
    ).toBe("Enter a valid contact email.");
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
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body)).not.toHaveProperty(
      "contactId",
    );
    expect(screen.queryByLabelText("Contact name")).toBeNull();
    expect(new FormData(form).get("contact")).toBe("");
  });

  it("asks for name and email when there are no saved contacts and creates a snapshot-only ticket", async () => {
    const fetchMock = vi.fn().mockResolvedValue(created("ticket-new"));
    vi.stubGlobal("fetch", fetchMock);
    const form = getForm(
      render(<NewTicketForm contacts={[]} queues={queues} />).container,
    );
    expect(
      screen.queryByRole("combobox", { name: "Contact", exact: true }),
    ).toBeNull();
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
    expect(
      await screen.findByRole("link", { name: "View ticket" }),
    ).toHaveProperty("pathname", "/support/tickets/ticket-new");
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body)).toEqual({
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
    for (const name of ["Contact", "Support track", "Priority"])
      expect(screen.getByRole("combobox", { name, exact: true }).tagName).toBe(
        "BUTTON",
      );
    expect(Object.fromEntries(new FormData(form))).toEqual(defaults);
    expect(form.checkValidity()).toBe(false);
  });
  it("submits once while pending and resets all controls after success", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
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
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/admin/support/tickets");
    expect(JSON.parse(String(init?.body))).toEqual({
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
    expect(await screen.findByText("Try again")).toBeTruthy();
    expect(new FormData(form).get("contact")).toBe("contact-1");
    expect(new FormData(form).get("priority")).toBe("urgent");
    fireEvent.submit(form);
    expect(await screen.findByText("Created ticket ticket-2")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
describe("The new ticket form reads the create's answer through its route's schema, and an unknown outcome holds Create (rule A)", () => {
  const UNKNOWN_CREATE =
    "The ticket may have been created, but its answer couldn’t be read. Check the support tickets before you create it again.";

  async function submitAnswered(answer: () => Promise<Response>) {
    const fetchMock = vi.fn(answer);
    vi.stubGlobal("fetch", fetchMock);
    const form = intake();
    await fillIntake();
    fireEvent.submit(form);
    return { fetchMock, form };
  }

  async function expectCreateHeld(
    fetchMock: ReturnType<typeof vi.fn>,
    form: HTMLFormElement,
  ) {
    expect(
      await screen.findByText("The ticket may have been created"),
    ).toBeTruthy();
    expect(screen.getByText(UNKNOWN_CREATE)).toBeTruthy();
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
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  }

  it("says a ticket may have been created when the answer is of the wrong shape", async () => {
    const { fetchMock, form } = await submitAnswered(async () =>
      Response.json({ id: 7 }, { status: 201 }),
    );
    await expectCreateHeld(fetchMock, form);
  });

  it("says the same of a ticket status this screen does not know", async () => {
    const { fetchMock, form } = await submitAnswered(async () =>
      created("ticket-9", { status: "archived" }),
    );
    await expectCreateHeld(fetchMock, form);
  });

  it("says the same when the route fails with a 5xx", async () => {
    const { fetchMock, form } = await submitAnswered(async () =>
      Response.json(
        { error: "The ticket couldn’t be saved. Try again." },
        { status: 500 },
      ),
    );
    await expectCreateHeld(fetchMock, form);
  });

  it("says the same when the request threw after it was sent", async () => {
    const { fetchMock, form } = await submitAnswered(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expectCreateHeld(fetchMock, form);
  });

  it("shows a refusal in the screen's own words when the route's are not text, and leaves Create available", async () => {
    const { fetchMock, form } = await submitAnswered(async () =>
      Response.json({ error: { code: "invalid" } }, { status: 422 }),
    );
    expect(
      await screen.findByText("Unable to create support ticket."),
    ).toBeTruthy();
    expect(screen.queryByText("The ticket may have been created")).toBeNull();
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
  function serve(reads: Array<() => Promise<Response>>) {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") throw new TypeError("Failed to fetch");
      const next = reads.length > 1 ? reads.shift()! : reads[0]!;
      return next();
    });
    vi.stubGlobal("fetch", fetchMock);
    return {
      posts: () =>
        fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")
          .length,
    };
  }

  function heldRead() {
    let answer: (response: Response) => void = () => {};
    const promise = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    return { read: () => promise, answer: (r: Response) => answer(r) };
  }

  it("reads the tickets at once and, when a stored ticket matches, links it and offers only Create another anyway", async () => {
    const routes = serve([async () => Response.json([ticketBody("ticket-7")])]);
    const form = intake();
    await fillIntake();
    fireEvent.submit(form);

    expect(
      await screen.findByText("A stored ticket matches this one: ticket-7."),
    ).toBeTruthy();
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

    expect(
      await screen.findByText("No stored ticket matches this one."),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Create ticket" })
        .hasAttribute("disabled"),
    ).toBe(false);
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
    expect(await screen.findByText(READ_FAILED_TOO)).toBeTruthy();
    first.unmount();

    render(<NewTicketForm contacts={contacts} queues={queues} />);

    expect(screen.getByText("The ticket may have been created")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Create ticket" })
        .hasAttribute("disabled"),
    ).toBe(true);
    await act(async () => second.answer(Response.json([])));
    expect(
      await screen.findByText("No stored ticket matches this one."),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Create ticket" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
});
describe("support ticket server GET filters", () => {
  it("preserves names and URL defaults, then serializes explicit All choices", async () => {
    const form = getForm(
      render(
        await SupportTicketsPage({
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
        await SupportTicketsPage({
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
