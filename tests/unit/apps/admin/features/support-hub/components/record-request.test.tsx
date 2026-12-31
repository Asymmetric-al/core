// @vitest-environment jsdom

import type { SupportCover } from "@asym/api/admin/support-hub/answers";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { toast } from "sonner";
import { afterEach, expect, test, vi } from "vitest";

import { recordSupportRequestSchema } from "../../../../../../../packages/api/src/admin/support-hub/schemas";
import { RecordRequest } from "../../../../../../../apps/admin/features/support-hub/components/requests/RecordRequest";
import { supportQueries, supportWriteBody } from "../support-fixture";

import type { SupportAssignee } from "../../../../../../../apps/admin/features/support-hub/types";
import type { z } from "zod";

afterEach(cleanup);

const me: SupportAssignee = {
  id: "agent-1",
  name: "Ana",
  email: "staff@example.test",
  title: null,
  avatarUrl: null,
};

const help = { id: "help", name: "Help", people: [{ id: "ana", name: "Ana" }] };

const phone = {
  id: "phone",
  name: "Phone calls",
  people: [{ id: "ana", name: "Ana" }],
};

const alone = { id: "alone", name: "Alone", people: [] };

const cover = (change: Partial<SupportCover> = {}): SupportCover => ({
  inboxes: [help],
  agents: [],
  staff: null,
  takesRequests: true,
  ...change,
});

type Answer = () => Promise<Response>;

const recorded: Answer = async () =>
  Response.json({ conversationId: "request-1" });

const lost: Answer = async () => {
  throw new TypeError("The connection was lost");
};

const refused =
  (status: number, error: string, code?: string): Answer =>
  async () =>
    Response.json(
      { error, code },
      { status, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
    );

function open(
  stored: SupportCover,
  {
    agents = [me],
    answers = [],
  }: { agents?: SupportAssignee[]; answers?: Answer[] } = {},
) {
  const sent: z.output<typeof recordSupportRequestSchema>[] = [];
  const push = vi.fn<(href: string) => void>();
  const desk = { sent, push, readCover: () => Response.json(stored) };
  const { fetchSupport, staffWrapper: Staff } = supportQueries();
  fetchSupport.mockImplementation(async (path, init) => {
    if (path === "/api/admin/support/requests" && init.method === "POST") {
      sent.push(recordSupportRequestSchema.parse(supportWriteBody(init)));
      const answer = answers.shift() ?? lost;

      return await answer();
    }

    if (path === "/api/admin/support/inboxes/cover") {
      return desk.readCover();
    }

    if (path === "/api/admin/support/agents") {
      return Response.json({ agents });
    }

    throw new Error(`Unexpected request: ${path}`);
  });

  const router = {
    back: vi.fn<() => void>(),
    bfcacheId: "record-request-test",
    forward: vi.fn<() => void>(),
    prefetch: vi.fn<() => void>(),
    push,
    refresh: vi.fn<() => void>(),
    replace: vi.fn<() => void>(),
  };

  render(<RecordRequest />, {
    wrapper: ({ children }) => (
      <AppRouterContext value={router}>
        <Staff>{children}</Staff>
      </AppRouterContext>
    ),
  });

  return desk;
}

const field = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });

const type = (name: string, value: string) =>
  fireEvent.change(field(name), { target: { value } });

const press = (name: string) => screen.getByRole("button", { name }).click();

async function fill() {
  fireEvent.click(await screen.findByRole("radio", { name: "Phone" }));
  type("What it is about", "A receipt");
  type("What they asked for", "Asked for a receipt.");
}

const inboxField = () => screen.getByRole("combobox", { name: "Inbox" });

async function choose(inbox: string) {
  fireEvent.click(inboxField());
  const option = await screen.findByRole("option", { name: inbox });
  fireEvent.mouseMove(option);
  fireEvent.click(option);
}

const comeBack = () =>
  act(async () => {
    window.dispatchEvent(new Event("visibilitychange"));
  });

const aboutInbox = () =>
  (inboxField().getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
    .join(" ");

const REQUEST = {
  channel: "phone",
  inboxId: "help",
  title: "A receipt",
  account: "Asked for a receipt.",
  personName: null,
  callback: null,
  receivedAt: null,
  receivedOn: null,
};

const shown = (since: number) =>
  toast
    .getHistory()
    .slice(since)
    .map((entry) => ("title" in entry ? entry.title : null));

test("records a request and opens its conversation, and says that no email was sent", async () => {
  const { sent, push } = open(cover(), { answers: [recorded] });
  const since = toast.getHistory().length;
  await fill();
  expect(screen.getByText("Looked after by Ana.")).toBeTruthy();
  expect(
    screen.getByText("No email will be sent to the requester."),
  ).toBeTruthy();
  press("Record request");

  await waitFor(() =>
    expect(push).toHaveBeenCalledExactlyOnceWith("/support?id=request-1"),
  );
  expect(sent.map(({ requestId, ...request }) => request)).toStrictEqual([
    REQUEST,
  ]);
  expect(shown(since)).toStrictEqual(["Request recorded. No email was sent."]);
});

test("tells assistive technology which answers it needs", async () => {
  open(cover({ inboxes: [help, phone] }));
  await screen.findByRole("button", { name: "Record request" });

  expect(
    screen
      .getByRole("radiogroup", { name: "How they asked" })
      .getAttribute("aria-required"),
  ).toBe("true");
  expect(
    screen
      .getByRole("combobox", { name: "Inbox" })
      .getAttribute("aria-required"),
  ).toBe("true");
  expect(
    screen
      .getAllByRole("textbox")
      .filter((input) => input.matches(":required"))
      .map((input) => input.getAttribute("id")),
  ).toStrictEqual([
    field("What it is about").id,
    field("What they asked for").id,
  ]);
});

test("sends nothing while something is missing, ties each reason to its field, and goes to the first", async () => {
  const { sent } = open(cover({ inboxes: [help, phone] }));
  await screen.findByRole("button", { name: "Record request" });
  press("Record request");

  const problem = await screen.findByText("Say what it is about.");
  expect(field("What it is about").getAttribute("aria-describedby")).toContain(
    problem.id,
  );
  expect(
    screen
      .getByRole("radiogroup", { name: "How they asked" })
      .getAttribute("aria-describedby"),
  ).toBe(screen.getByText("Choose how they asked.").id);
  expect(screen.getByText("Choose an inbox.").id).toBe(
    screen
      .getByRole("combobox", { name: "Inbox" })
      .getAttribute("aria-describedby"),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("radio", { name: "Phone" }),
  );
  expect(sent).toStrictEqual([]);

  type("What it is about", "A receipt");
  expect(screen.queryByText("Say what it is about.")).toBeNull();
  expect(screen.getByText("Choose how they asked.")).toBeTruthy();
});

test("keeps every word after a lost answer, and sends the same request again", async () => {
  const { sent, push } = open(cover(), { answers: [lost, recorded] });
  await fill();
  press("Record request");

  await expect(
    screen.findByText("Your request isn’t confirmed"),
  ).resolves.toBeTruthy();
  expect(field("What they asked for").readOnly).toBe(true);
  expect(field("What they asked for").value).toBe("Asked for a receipt.");
  expect(push).not.toHaveBeenCalled();

  press("Send again");
  await waitFor(() =>
    expect(push).toHaveBeenCalledExactlyOnceWith("/support?id=request-1"),
  );
  expect(sent).toHaveLength(2);
  expect(sent[1]).toStrictEqual(sent[0]);
});

test("says why a request is refused, and lets staff change it and send it", async () => {
  const gone = "This inbox isn’t there any more. Choose another one.";

  const { sent, push } = open(cover(), {
    answers: [refused(409, gone, "request_inbox_gone"), recorded],
  });

  await fill();
  press("Record request");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(`Nothing new was recorded${gone}`);
  expect(field("What it is about").readOnly).toBe(false);

  type("What it is about", "A receipt for 2025");
  expect(screen.queryByRole("alert")).toBeNull();
  press("Record request");
  await waitFor(() =>
    expect(push).toHaveBeenCalledExactlyOnceWith("/support?id=request-1"),
  );
  expect(sent.map(({ title }) => title)).toStrictEqual([
    "A receipt",
    "A receipt for 2025",
  ]);
});

test("is empty again once a request is recorded, and the next one is another request", async () => {
  const { sent, push } = open(cover(), { answers: [recorded, recorded] });
  await fill();
  press("Record request");
  await waitFor(() => expect(push).toHaveBeenCalledOnce());
  expect(field("What it is about").value).toBe("");
  expect(field("What they asked for").value).toBe("");
  expect(screen.getByRole("radio", { name: "Phone" })).toHaveProperty(
    "ariaChecked",
    "false",
  );

  await fill();
  press("Record request");
  await waitFor(() => expect(push).toHaveBeenCalledTimes(2));
  expect(sent[1]?.requestId).not.toBe(sent[0]?.requestId);
});

test("still says that a request may be recorded when it is refused after a lost answer", async () => {
  const noAgent = "Only an active support agent can do this.";

  const { sent, push } = open(cover(), {
    answers: [lost, refused(403, noAgent), recorded],
  });

  await fill();
  press("Record request");
  await screen.findByText("Your request isn’t confirmed");
  press("Send again");

  await screen.findByText(noAgent);
  expect(screen.getByRole("status").textContent).toContain(
    "It may have been recorded already.",
  );
  expect(screen.queryByText("Nothing new was recorded")).toBeNull();
  expect(field("What it is about").readOnly).toBe(true);

  press("Send again");
  await waitFor(() => expect(push).toHaveBeenCalledOnce());
  expect(new Set(sent.map(({ requestId }) => requestId)).size).toBe(1);
});

test("can't be sent to an inbox nobody covers", async () => {
  const { sent } = open(cover({ inboxes: [help, alone] }));
  await fill();
  await choose("Alone");
  await screen.findByText("Nobody covers this inbox.");
  press("Record request");
  await waitFor(() =>
    expect(inboxField().getAttribute("aria-invalid")).toBe("true"),
  );
  expect(sent).toStrictEqual([]);
});

test("tells an administrator where to choose who covers the inbox, without leaving the request", async () => {
  open(cover({ inboxes: [help, alone], staff: [] }));
  await fill();
  await choose("Alone");
  await screen.findByText("Nobody covers this inbox.");

  expect(aboutInbox()).toBe(
    "Nobody covers this inbox. Choose another one, or choose who covers it. What you wrote stays here.",
  );

  const link = screen.getByRole("link", {
    name: /^Choose who covers it\s*\(opens in a new tab\)$/,
  });

  expect(link.getAttribute("href")).toBe("/support/settings/inbox");
  expect(link.getAttribute("target")).toBe("_blank");
});

test("tells everybody else to ask an administrator, also when no inbox is covered any more", async () => {
  const desk = open(cover({ inboxes: [help, alone] }));
  await fill();
  await choose("Alone");
  await screen.findByText("Nobody covers this inbox.");
  expect(aboutInbox()).toBe(
    "Nobody covers this inbox. Choose another one, or ask an administrator to choose who covers it. What you wrote stays here.",
  );

  desk.readCover = () =>
    Response.json(cover({ inboxes: [{ ...help, people: [] }, alone] }));
  await comeBack();
  await waitFor(() =>
    expect(aboutInbox()).toBe(
      "Nobody covers this inbox. Please ask an administrator to choose who covers it. What you wrote stays here.",
    ),
  );
  expect(screen.queryByRole("link")).toBeNull();
  expect(field("What they asked for").value).toBe("Asked for a receipt.");
});

test("notices that somebody covers the inbox now, and records what staff wrote before", async () => {
  const desk = open(cover({ inboxes: [help, alone], staff: [] }), {
    answers: [recorded],
  });

  await fill();
  await choose("Alone");
  press("Record request");
  await waitFor(() =>
    expect(inboxField().getAttribute("aria-invalid")).toBe("true"),
  );

  screen.getByRole("link", { name: /Choose who covers it/ }).focus();
  desk.readCover = () =>
    Response.json(
      cover({
        inboxes: [help, { ...alone, people: [{ id: "ben", name: "Ben" }] }],
        staff: [],
      }),
    );
  await comeBack();

  await screen.findByText("Looked after by Ben.");
  expect(aboutInbox()).toBe("Looked after by Ben.");
  expect(inboxField().getAttribute("aria-invalid")).toBe("false");
  expect(document.activeElement).toBe(inboxField());

  press("Record request");
  await waitFor(() => expect(desk.push).toHaveBeenCalledOnce());
  expect(desk.sent).toMatchObject([{ ...REQUEST, inboxId: "alone" }]);
});

test("says that the inbox lost its last person only as long as that is true", async () => {
  const desk = open(cover({ staff: [] }), {
    answers: [
      refused(
        409,
        "Nobody covers this inbox. Choose another one, or ask an administrator to choose who covers it.",
        "request_inbox_uncovered",
      ),
      recorded,
    ],
  });

  const lookedAfterBy = (...people: { id: string; name: string }[]) => {
    desk.readCover = () =>
      Response.json(cover({ inboxes: [{ ...help, people }], staff: [] }));
  };

  await fill();
  lookedAfterBy();
  press("Record request");
  await waitFor(() =>
    expect(aboutInbox()).toBe(
      "Nobody covers this inbox. Please choose who covers it. What you wrote stays here.",
    ),
  );
  expect(screen.getByRole("alert").textContent).toBe(
    "Nothing new was recordedNobody covers this inbox.",
  );

  lookedAfterBy({ id: "ben", name: "Ben" });
  await comeBack();
  await screen.findByText("Looked after by Ben.");
  expect(screen.queryByRole("alert")).toBeNull();

  press("Record request");
  await waitFor(() => expect(desk.push).toHaveBeenCalledOnce());
  expect(desk.sent).toHaveLength(2);
  expect(desk.sent[1]).toStrictEqual(desk.sent[0]);
});

test("keeps what staff wrote while the inboxes can't be read again", async () => {
  const desk = open(cover(), { answers: [recorded] });
  await fill();

  desk.readCover = () => Response.json({ error: "Not now" }, { status: 500 });
  await comeBack();
  expect(aboutInbox()).toBe("Looked after by Ana.");

  press("Record request");
  await waitFor(() => expect(desk.push).toHaveBeenCalledOnce());
  expect(desk.sent).toMatchObject([REQUEST]);
});

test("sends nothing after the inboxes were refused, and goes on with the same words later", async () => {
  const desk = open(cover(), { answers: [recorded] });
  const { readCover } = desk;
  await fill();

  desk.readCover = () => Response.json({ error: "Not now" }, { status: 403 });
  await comeBack();
  await screen.findByText("Couldn’t load the inboxes");
  press("Record request");
  expect(desk.sent).toStrictEqual([]);

  desk.readCover = readCover;
  press("Try again");
  await screen.findByText("Looked after by Ana.");
  press("Record request");
  await waitFor(() => expect(desk.push).toHaveBeenCalledOnce());
  expect(desk.sent).toMatchObject([REQUEST]);
});

test("starts anew when the unconfirmed request went to Member Care in the meantime", async () => {
  const { sent } = open(cover(), {
    answers: [lost, refused(404, "Not found"), recorded],
  });

  await fill();
  press("Record request");
  await screen.findByText("Your request isn’t confirmed");

  const since = toast.getHistory().length;
  press("Send again");
  await waitFor(() =>
    expect(shown(since)).toStrictEqual([
      "This request was recorded and has left Support Hub since then.",
    ]),
  );
  expect(field("What they asked for").value).toBe("");
  expect(screen.queryByText("Your request isn’t confirmed")).toBeNull();

  await fill();
  press("Record request");
  await waitFor(() => expect(sent).toHaveLength(3));
  expect(sent[1]?.requestId).toBe(sent[0]?.requestId);
  expect(sent[2]?.requestId).not.toBe(sent[0]?.requestId);
});

test("says that nobody can record requests while it isn't turned on", async () => {
  open(cover({ takesRequests: false }));
  await expect(
    screen.findByRole("heading", {
      name: "Support Hub can’t record requests yet",
    }),
  ).resolves.toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("tells staff who are no agent what to do", async () => {
  open(cover(), { agents: [] });
  await expect(
    screen.findByRole("heading", {
      name: "Only a support agent can record a request",
    }),
  ).resolves.toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByRole("link").getAttribute("href")).toBe("/support");
});

test("sends an administrator to the settings that are missing", async () => {
  open(cover({ inboxes: [], staff: [] }));
  await expect(
    screen.findByRole("link", { name: "Add an inbox" }),
  ).resolves.toHaveProperty("pathname", "/support/settings/inbox");
  cleanup();

  open(cover({ inboxes: [alone], staff: [] }));
  await expect(
    screen.findByRole("link", { name: "Choose who covers it" }),
  ).resolves.toHaveProperty("pathname", "/support/settings/inbox");
  cleanup();

  open(cover({ staff: [] }), { agents: [] });
  await expect(
    screen.findByRole("link", { name: "Choose who can answer" }),
  ).resolves.toHaveProperty("pathname", "/support/settings/collaborators");
});
