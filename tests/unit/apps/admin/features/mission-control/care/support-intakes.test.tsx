// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import type {
  SealedCareIntake,
  SealedCareIntakes,
} from "@asym/database/sealed-care";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { CaseIntakes } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/case-intakes";
import { SealedIntakeView } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/intake-view";
import { logSentence } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/sealed-care-words";
import {
  SupportIntakes as SupportIntakeList,
  SupportIntakeShortcut,
} from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/support-intakes";
import { useSealedCareIntakes } from "../../../../../../../apps/admin/features/mission-control/care/hooks/use-care";
import { SupportReceivers } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/support-receivers";

configure({ asyncUtilTimeout: 10_000 });

const id = (end: string) => `00000000-0000-4000-8000-0000000000${end}`;

const INTAKE = id("a1");
const CASE = id("c1");
const WORKER = id("d1");
const YOU = id("e1");
const OTHER = id("e2");
const AT = "2026-12-24T10:00:00.000Z";
const API = "/api/admin/member-care";
const NEXT_PAGE = `GET ${API}/intakes?closed=false&${new URLSearchParams({ before: AT, intake_id: INTAKE })}`;
const SECRET = "Lantern-word: I can’t go on like this.";
const EARLIER = "Harbour-word: this is where it began.";

const waiting: SealedCareIntakes["items"][number] = {
  id: INTAKE,
  subject: "A private matter",
  sender_name: "Sam Sender",
  sender_email: "sam@example.test",
  transferred_at: AT,
  last_arrived_at: AT,
  new_reply: false,
  closed_at: null,
  personnel_id: null,
};

const list: SealedCareIntakes = {
  receives: true,
  has_receiver: true,
  waiting_for_receiver: 0,
  items: [waiting],
  has_more: false,
};

const message: SealedCareIntake["messages"][number] = {
  id: id("b2"),
  message_no: 2,
  kind: "received",
  author_name: "Sam Sender",
  author_email: "sam@example.test",
  text: SECRET,
  html: null,
  posted_at: AT,
  arrived_after: false,
  was_sent: null,
  file_count: 0,
  file_names: [],
};

const intake: SealedCareIntake = {
  id: INTAKE,
  subject: "A private matter",
  sender_name: "Sam Sender",
  sender_email: "sam@example.test",
  transferred_at: AT,
  source: "support",
  transferred_by_name: "Ada Agent",
  closed_at: null,
  standing: "receiver",
  case: null,
  people: [
    { user_id: YOU, name: "Cam Carer", is_you: true, until: null },
    { user_id: OTHER, name: "Rae Receiver", is_you: false, until: null },
  ],
  messages: [message],
  next_before_no: null,
};

const directory = {
  personnel: [
    { id: WORKER, name: "Willa Worker" },
    { id: id("d2"), name: "Wes Worker" },
  ].map((worker) => ({
    ...worker,
    nameMissing: false,
    initials: "WW",
    role: "Worker",
    region: "Africa",
    location: "Somewhere",
    timezone: "UTC",
    status: "Healthy",
    lastCheckIn: null,
    healthSignals: {
      emotional: null,
      spiritual: null,
      physical: null,
      financial: null,
    },
    careGaps: [],
  })),
  personnelTotal: 2,
  activities: [],
  requirements: [],
  goals: [],
  lastContacts: {},
};

const answers = new Map<string, () => Response>();
const sent = vi.fn<(call: string, body: unknown) => void>();
const push = vi.fn<(href: string) => void>();

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  push,
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  bfcacheId: "admin",
};

function answer(call: string, body: unknown, status = 200) {
  answers.set(call, () => Response.json(body, { status }));
}

function SupportIntakes({ shortcut }: { shortcut?: boolean }) {
  const query = useSealedCareIntakes(false);

  return (
    <>
      {shortcut ? <SupportIntakeShortcut query={query} /> : null}
      <SupportIntakeList query={query} />
    </>
  );
}

function show(ui: React.ReactNode) {
  return render(
    <QueryProvider>
      <AppRouterContext.Provider value={router}>{ui}</AppRouterContext.Provider>
    </QueryProvider>,
  );
}

const comeBack = () =>
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });

function failRefresh(closed = false) {
  answer(`GET ${API}/intakes?closed=${closed}`, { error: "Unavailable" }, 503);
  comeBack();

  return screen.findByRole("alert");
}

const kept = () =>
  JSON.stringify(
    getQueryClient()
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data ?? null),
  );

const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  const client = getQueryClient();
  const defaults = client.getDefaultOptions();
  client.clear();
  client.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retryDelay: 0 },
  });
  answers.clear();
  sent.mockReset();
  push.mockReset();
  answer(`GET ${API}/intakes?closed=false`, list);
  answer(`GET ${API}/intakes/${INTAKE}`, intake);
  answer(`GET ${API}/dashboard`, directory);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const request = new Request(new URL(url, "http://localhost"), init);
    const call = `${request.method} ${url}`;
    const found = answers.get(call);

    if (!found) {
      throw new Error(`Unexpected request ${call}`);
    }

    if (request.method !== "GET") {
      const text = await request.text();
      sent(call, text === "" ? null : JSON.parse(text));
    }

    return found();
  });

  return () => client.setDefaultOptions(defaults);
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("conversations from Support on the Member Care overview (AL-2899)", () => {
  it("lists what waits for a receiving carer and links each one", async () => {
    answer(`GET ${API}/intakes?closed=false`, {
      ...list,
      items: [
        waiting,
        { ...waiting, id: id("a2"), subject: "", new_reply: true },
      ],
    });
    show(<SupportIntakes />);

    const section = await screen.findByRole("region", {
      name: "Conversations from Support",
    });

    const links = within(section).getAllByRole("link");
    expect(links[0]?.getAttribute("href")).toBe(`/care/intakes/${INTAKE}`);
    expect(links[0]?.textContent).toContain("A private matter");
    expect(links[0]?.textContent).toContain("Sam Sender");
    expect(links[0]?.textContent).not.toContain("New reply");
    expect(links[1]?.textContent).toContain("No subject");
    expect(links[1]?.textContent).toContain("New reply");
  });

  it("warns when a focus refresh fails and lets the carer retry without losing the list", async () => {
    answer(`GET ${API}/intakes?closed=false`, { ...list, has_more: true });
    show(<SupportIntakes shortcut />);
    const link = await screen.findByRole("link", { name: /A private matter/ });
    const jump = screen.getByRole("link", { name: /From Support.*1/ });
    link.focus();

    const notice = await failRefresh();
    expect(notice.textContent).toMatch(/may be out of date/i);
    expect(document.activeElement).toBe(link);
    expect(link.compareDocumentPosition(notice)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(
      screen.getByRole("link", { name: /From Support.*couldn’t refresh/i }),
    ).toBe(jump);
    expect(
      screen
        .getByRole("button", { name: "Load more conversations" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    const retry = within(notice).getByRole("button", { name: "Retry" });
    expect(retry.tabIndex).toBe(0);
    answer(`GET ${API}/intakes?closed=false`, { ...list, items: [] });
    fireEvent.click(retry);
    await screen.findByText("Nothing is waiting.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("A private matter")).toBeNull();
  });

  it.each([
    { receives: true, has_receiver: true, waiting_for_receiver: 0 },
    { receives: false, has_receiver: true, waiting_for_receiver: 0 },
    { receives: false, has_receiver: false, waiting_for_receiver: 2 },
  ])(
    "drops stale claims about what’s waiting (receives $receives, has receiver $has_receiver)",
    async (receiving) => {
      answer(`GET ${API}/intakes?closed=false`, {
        ...list,
        ...receiving,
        items: [],
      });
      show(<SupportIntakes />);
      await waitFor(() => expect(kept()).toContain('"items":[]'));
      const notice = await failRefresh();
      expect(screen.queryByText("Nothing is waiting.")).toBeNull();
      expect(screen.queryByText(/nobody can open them now/)).toBeNull();
      answer(`GET ${API}/intakes?closed=false`, list);
      fireEvent.click(within(notice).getByRole("button", { name: /Retry/ }));
      await screen.findByText("A private matter");
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("withdraws the previous list if retry finds the carer has lost access", async () => {
    show(<SupportIntakes shortcut />);
    await screen.findByText("A private matter");
    const notice = await failRefresh();

    answer(`GET ${API}/intakes?closed=false`, { error: "Denied" }, 403);
    fireEvent.click(within(notice).getByRole("button", { name: /Retry/ }));
    await screen.findByText("Couldn’t load the conversations from Support");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByText("A private matter")).toBeNull();
    expect(screen.queryByRole("link", { name: /From Support.*1/ })).toBeNull();
    expect(kept()).not.toContain("A private matter");
  });

  it("offers only the relevant recovery for first and next page failures", async () => {
    answer(`GET ${API}/intakes?closed=false`, { error: "Unavailable" }, 503);
    show(<SupportIntakes />);
    const failure = await screen.findByRole("alert");
    answer(`GET ${API}/intakes?closed=false`, { ...list, has_more: true });
    fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
    await screen.findByText("A private matter");

    answer(NEXT_PAGE, { error: "Unavailable" }, 503);
    press("Load more conversations");
    const more = await screen.findByRole("alert");
    expect(more.textContent).toMatch(/couldn’t load more/i);
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(screen.getByText("A private matter")).toBeTruthy();
  });

  it("names a recorded request by whoever asked, or says that they gave no name", async () => {
    answer(`GET ${API}/intakes?closed=false`, {
      ...list,
      items: [
        { ...waiting, sender_email: null },
        { ...waiting, id: id("a2"), sender_name: null, sender_email: null },
      ],
    });
    show(<SupportIntakes />);

    const [named, nameless] = within(
      await screen.findByRole("region", { name: "Conversations from Support" }),
    ).getAllByRole("link");

    expect(named?.textContent).toContain("Sam Sender");
    expect(nameless?.textContent).toContain("No name given");
  });

  it("shows closed ones only when asked", async () => {
    answer(`GET ${API}/intakes?closed=false`, { ...list, items: [] });
    answer(`GET ${API}/intakes?closed=true`, {
      ...list,
      items: [{ ...waiting, subject: "Settled matter", closed_at: AT }],
    });
    show(<SupportIntakes />);
    await screen.findByText("Nothing is waiting.");
    expect(screen.queryByText("Settled matter")).toBeNull();
    press("Show closed conversations");
    await screen.findByText("Settled matter");
  });

  it("retries a failed refresh of closed conversations separately", async () => {
    answer(`GET ${API}/intakes?closed=true`, { ...list, items: [] });
    show(<SupportIntakes />);
    await screen.findByText("A private matter");
    press("Show closed conversations");
    await screen.findByText("No conversation is closed.");

    const notice = await failRefresh(true);
    expect(notice.textContent).toMatch(/closed conversations/i);
    expect(screen.queryByText("No conversation is closed.")).toBeNull();
    answer(`GET ${API}/intakes?closed=true`, {
      ...list,
      items: [
        { ...waiting, id: id("a2"), subject: "Settled matter", closed_at: AT },
      ],
    });
    fireEvent.click(within(notice).getByRole("button", { name: /Retry/ }));
    await screen.findByText("Settled matter");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("A private matter")).toBeTruthy();
  });

  it("places a failed closed refresh after the links a carer can still open", async () => {
    answer(`GET ${API}/intakes?closed=true`, {
      ...list,
      items: [
        { ...waiting, id: id("a2"), subject: "Settled matter", closed_at: AT },
      ],
    });
    show(<SupportIntakes />);
    await screen.findByText("A private matter");
    press("Show closed conversations");
    const link = await screen.findByRole("link", { name: /Settled matter/ });
    link.focus();
    const notice = await failRefresh(true);
    expect(document.activeElement).toBe(link);
    expect(link.compareDocumentPosition(notice)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("loads the next page from where the last one ended", async () => {
    answer(`GET ${API}/intakes?closed=false`, { ...list, has_more: true });
    answer(NEXT_PAGE, {
      ...list,
      items: [{ ...waiting, id: id("a2"), subject: "Older" }],
    });
    show(<SupportIntakes />);
    await screen.findByText("A private matter");
    press("Load more conversations");
    await screen.findByText("Older");
    expect(
      screen.queryByRole("button", { name: "Load more conversations" }),
    ).toBeNull();
  });

  it("tells every carer how many wait while nobody receives, and nothing else about them", async () => {
    answer(`GET ${API}/intakes?closed=false`, {
      receives: false,
      has_receiver: false,
      waiting_for_receiver: 2,
      items: [],
      has_more: false,
    });
    show(<SupportIntakes />);

    const alert = await screen.findByText(
      "Conversations wait for a receiving carer",
    );

    expect(document.body.textContent).toContain("2 conversations");
    expect(
      screen
        .getByRole("link", { name: "Choose who receives them" })
        .getAttribute("href"),
    ).toBe("/care/settings");
    expect(alert).toBeTruthy();
    expect(screen.queryByRole("region")).toBeNull();
  });

  it.each([
    ["the list", "Load more conversations", NEXT_PAGE],
    [
      "the closed ones",
      "Show closed conversations",
      `GET ${API}/intakes?closed=true`,
    ],
  ])(
    "starts again when a carer turns out to receive no longer while they open more of %s",
    async (_, more, call) => {
      answer(`GET ${API}/intakes?closed=false`, { ...list, has_more: true });
      show(<SupportIntakes />);
      await screen.findByText("A private matter");

      const now = {
        ...list,
        receives: false,
        items: [{ ...waiting, id: id("a3"), subject: "On my case" }],
      };

      answer(call, { ...now, items: [] });
      answer(`GET ${API}/intakes?closed=false`, now);
      press(more);
      await screen.findByText("On my case");
      expect(screen.queryByText("A private matter")).toBeNull();
      expect(kept()).not.toContain("A private matter");
      expect(
        screen.getByText("A new reply came for a sealed case you are on."),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: /closed conversations/ }),
      ).toBeNull();
    },
  );

  it("shows nothing to a carer who receives nothing", async () => {
    answer(`GET ${API}/intakes?closed=false`, {
      ...list,
      receives: false,
      items: [],
    });
    const { container } = show(<SupportIntakes />);
    await waitFor(() => expect(kept()).toContain('"receives":false'));
    expect(container.textContent).toBe("");
  });
});

describe("one conversation from Support", () => {
  it("explains a message sent directly to Care and keeps the intake actions", async () => {
    answer(`GET ${API}/intakes/${INTAKE}`, {
      ...intake,
      source: "email",
      transferred_by_name: null,
    });
    show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText(SECRET);
    expect(
      screen.getByText(
        /This email may belong to a sealed conversation, so it went directly to Member Care\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Handed over by/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Close conversation" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start a sealed case" }),
    ).toBeTruthy();
  });

  it("warns when the open conversation fails to refresh and retries in place", async () => {
    show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText(SECRET);
    answer(`GET ${API}/intakes/${INTAKE}`, { error: "Unavailable" }, 503);
    comeBack();

    const notice = await screen.findByRole("alert");
    expect(notice.textContent).toMatch(/may be out of date/i);
    expect(screen.getByText(SECRET)).toBeTruthy();

    answer(`GET ${API}/intakes/${INTAKE}`, { ...intake, closed_at: AT });
    fireEvent.click(within(notice).getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: "Reopen conversation" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says what the newest answer says of it, not what the first one said", async () => {
    answer(`GET ${API}/intakes/${INTAKE}`, { ...intake, next_before_no: 2 });
    answer(`GET ${API}/intakes/${INTAKE}?before=2`, {
      ...intake,
      messages: [{ ...message, id: id("b1"), message_no: 1, text: EARLIER }],
      closed_at: AT,
      case: {
        id: CASE,
        personnel_id: WORKER,
        purpose: "Support after a loss",
      },
      people: [intake.people[0]],
    });
    show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText("Rae Receiver");
    press("Show earlier messages");
    await screen.findByText(EARLIER);
    expect(screen.getByText(SECRET)).toBeTruthy();
    expect(screen.queryByText("Rae Receiver")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Support after a loss" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Reopen conversation" }),
    ).toBeTruthy();
  });

  it.each([
    [
      "by phone, with what was said about it",
      {
        sender_name: "Sam Sender",
        request: {
          channel: "phone",
          callback: "+1 555 0100, evenings",
          received_at: null,
          received_on: "2026-12-20",
          recorded_at: AT,
        },
      },
      [
        "From Sam Sender · Handed over by",
        "Asked by phone on Dec 20, 2026 · Recorded in Support Hub on Dec 24, 2026",
        "How to reach them: +1 555 0100, evenings",
      ],
    ],
    [
      "in person, by somebody who left nothing",
      {
        sender_name: null,
        request: {
          channel: "in_person",
          callback: null,
          received_at: null,
          received_on: null,
          recorded_at: AT,
        },
      },
      [
        "From somebody who gave no name · Handed over by",
        "Asked in person · Recorded in Support Hub on Dec 24, 2026",
        "How to reach them: not recorded",
      ],
    ],
  ])("says how a request was made: %s", async (_how, facts, said) => {
    answer(`GET ${API}/intakes/${INTAKE}`, {
      ...intake,
      ...facts,
      sender_email: null,
      messages: [{ ...message, kind: "note", author_name: "Ada Agent" }],
    });
    show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText(SECRET);

    for (const words of said) {
      expect(document.body.textContent).toContain(words);
    }

    expect(document.body.textContent).not.toContain("null");
  });

  it("reads oldest first, says who can see it and that files stayed behind", async () => {
    answer(`GET ${API}/intakes/${INTAKE}`, {
      ...intake,
      messages: [
        {
          ...message,
          text: "",
          html: `<p>${SECRET}</p><script>alert("x")</script><img src="https://tracker.example.test/x.png">`,
          file_count: 2,
          file_names: ["letter.pdf", "photo.jpg"],
        },
        {
          ...message,
          id: id("b3"),
          message_no: 3,
          text: "I wrote again.",
          arrived_after: true,
          file_count: null,
        },
      ],
      next_before_no: 2,
    });
    answer(`GET ${API}/intakes/${INTAKE}?before=2`, {
      ...intake,
      messages: [
        {
          ...message,
          id: id("b1"),
          message_no: 1,
          kind: "note",
          author_name: "Ada Agent",
          author_email: null,
          text: EARLIER,
        },
      ],
    });
    const { container } = show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText(SECRET);
    expect(container.querySelector("img, script, iframe")).toBeNull();
    expect(container.textContent).not.toContain("tracker.example.test");
    expect(container.textContent).toContain("letter.pdf, photo.jpg");
    expect(container.textContent).toContain("could not be carried over");
    press("Show earlier messages");
    await screen.findByText(EARLIER);

    const messages = within(
      screen.getByRole("region", { name: "Messages" }),
    ).getAllByRole("listitem");

    expect(messages).toHaveLength(3);
    expect(messages[0]?.textContent).toContain(EARLIER);
    expect(messages[0]?.textContent).toContain("Internal note by Ada Agent");
    expect(messages[1]?.textContent).toContain("Message from Sam Sender");
    expect(messages[2]?.textContent).toContain("Arrived after the transfer");
    expect(messages[2]?.textContent).toContain(
      "If files came with this message",
    );

    const people = screen.getByRole("region", { name: "Who can see this" });
    expect(people.textContent).toContain("Cam Carer (you)");
    expect(people.textContent).toContain("Rae Receiver");
    expect(people.textContent).toContain("administrators included");
  });

  it("marks only a reply that has no record of being sent", async () => {
    const reply = { ...message, kind: "reply" as const, author_name: "Ada" };
    answer(`GET ${API}/intakes/${INTAKE}`, {
      ...intake,
      messages: [
        message,
        { ...reply, id: id("b3"), message_no: 3, was_sent: true },
        { ...reply, id: id("b4"), message_no: 4, was_sent: false },
      ],
    });
    show(<SealedIntakeView intakeId={INTAKE} />);

    const region = await screen.findByRole("region", { name: "Messages" });

    const unsent = within(region)
      .getAllByRole("listitem")
      .map((item) =>
        item.textContent.includes(
          "Nothing shows that this reply reached the sender. It may not have been sent, or it may have come back.",
        ),
      );

    expect(unsent).toEqual([false, false, true]);
  });

  it("asks to read a new reply before the conversation is closed", async () => {
    show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText(SECRET);
    answer(
      `PATCH ${API}/intakes/${INTAKE}`,
      { error: "A new reply came. Read it before you close the conversation." },
      409,
    );
    answer(`GET ${API}/intakes/${INTAKE}`, {
      ...intake,
      messages: [
        message,
        { ...message, id: id("b3"), message_no: 3, text: "One more thing." },
      ],
    });
    press("Close conversation");
    await screen.findByText("One more thing.");
    expect(toast.getToasts()).toMatchObject([
      {
        type: "error",
        title: "A new reply came. Read it before you close the conversation.",
      },
    ]);
    expect(
      screen.getByRole("button", { name: "Close conversation" }),
    ).toBeTruthy();
  });

  it("starts a sealed case about the worker the carer chose, and only then", async () => {
    show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText(SECRET);
    press("Start a sealed case");

    const dialog = await screen.findByRole("dialog", {
      name: "Start a sealed case",
    });

    fireEvent.change(within(dialog).getByLabelText("What is this case for?"), {
      target: { value: "Support after a loss" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Start case" }));
    await within(dialog).findByText("Choose who this case is about.");
    expect(sent).not.toHaveBeenCalled();

    const picker = within(dialog).getByRole("combobox", {
      name: "Who is this case about?",
    });

    expect(picker.textContent).not.toContain("Worker");
    fireEvent.click(picker);
    fireEvent.click(
      await screen.findByRole("option", { name: "Willa Worker" }),
    );
    answer(`POST ${API}/intakes/${INTAKE}/case`, { id: CASE }, 201);
    fireEvent.click(within(dialog).getByRole("button", { name: "Start case" }));
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith(`/care/cases/${CASE}`),
    );
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      `POST ${API}/intakes/${INTAKE}/case`,
      {
        personnelId: WORKER,
        purpose: "Support after a loss",
        requestId: z
          .guid()
          .parse(
            z.object({ requestId: z.string() }).parse(sent.mock.calls[0]?.[1])
              .requestId,
          ),
      },
    );
  });

  it("closes and reopens one that needs no case", async () => {
    show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText(SECRET);
    answer(`PATCH ${API}/intakes/${INTAKE}`, { changed: true });
    answer(`GET ${API}/intakes/${INTAKE}`, { ...intake, closed_at: AT });
    press("Close conversation");
    await screen.findByRole("button", { name: "Reopen conversation" });
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      `PATCH ${API}/intakes/${INTAKE}`,
      { closed: true },
    );
    expect(
      screen.queryByRole("button", { name: "Start a sealed case" }),
    ).toBeNull();
  });

  it("belongs to its case once it has one", async () => {
    answer(`GET ${API}/intakes/${INTAKE}`, {
      ...intake,
      standing: "counselor",
      case: { id: CASE, personnel_id: WORKER, purpose: "Support after a loss" },
    });
    show(<SealedIntakeView intakeId={INTAKE} />);

    const link = await screen.findByRole("link", {
      name: "Support after a loss",
    });

    expect(link.getAttribute("href")).toBe(`/care/cases/${CASE}`);

    for (const name of ["Start a sealed case", "Close conversation"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("hides an emergency conversation when the reader has no deadline", async () => {
    answer(`GET ${API}/intakes/${INTAKE}`, {
      ...intake,
      standing: "emergency",
      case: { id: CASE, personnel_id: WORKER, purpose: "Support after a loss" },
    });
    show(<SealedIntakeView intakeId={INTAKE} />);

    await screen.findByText("This conversation is not available");
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("shows an emergency reader until when, and takes the text away at the end", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    answer(`GET ${API}/intakes/${INTAKE}`, {
      ...intake,
      standing: "emergency",
      case: { id: CASE, personnel_id: WORKER, purpose: "Support after a loss" },
      people: [
        {
          user_id: YOU,
          name: "Eve Emergency",
          is_you: true,
          until: new Date(Date.now() + 3_600_000).toISOString(),
        },
      ],
    });
    show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText(SECRET);
    expect(screen.getByText("Emergency access is on")).toBeTruthy();
    answer(`GET ${API}/intakes/${INTAKE}`, { error: "Not found" }, 404);
    act(() => {
      vi.advanceTimersByTime(3_600_000);
    });
    expect(screen.getByText("This conversation is not available")).toBeTruthy();
    expect(document.body.textContent).not.toContain(SECRET);
    await waitFor(() => expect(kept()).not.toContain("Lantern-word"));
  });

  it("takes the text away when a later read is refused", async () => {
    show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText(SECRET);
    answer(`GET ${API}/intakes/${INTAKE}`, { error: "Not found" }, 404);
    comeBack();
    await screen.findByText("This conversation is not available");
    expect(document.body.textContent).not.toContain(SECRET);
    expect(kept()).not.toContain("Lantern-word");
  });
});

describe("the choice of a worker for a new case", () => {
  const PICKER = "Who is this case about?";
  const PURPOSE = "Support after a loss";

  async function chooseWorker() {
    show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText(SECRET);
    press("Start a sealed case");
    const dialog = await screen.findByRole("dialog");
    const worker = within(dialog).getByRole("combobox", { name: PICKER });
    const purpose = within(dialog).getByLabelText("What is this case for?");

    fireEvent.change(purpose, { target: { value: PURPOSE } });
    await waitFor(() => expect(worker).toHaveProperty("disabled", false));
    fireEvent.click(worker);
    fireEvent.click(
      await screen.findByRole("option", { name: "Willa Worker" }),
    );
    await waitFor(() => expect(worker.textContent).toContain("Willa Worker"));
    answer(`POST ${API}/intakes/${INTAKE}/case`, { id: CASE }, 201);

    return { dialog, worker, purpose };
  }

  async function reloadDirectory(body: unknown, status = 200) {
    answer(`GET ${API}/dashboard`, body, status);
    await act(async () => {
      await getQueryClient().refetchQueries({ type: "active" });
    });
  }

  it.each([401, 403, 200])(
    "requires a new selection when the chosen worker is no longer listed after a %i refresh",
    async (status) => {
      const { dialog, worker, purpose } = await chooseWorker();

      const changed = {
        ...directory,
        personnel: directory.personnel.slice(1),
        personnelTotal: 1,
      };

      await reloadDirectory(
        status === 200 ? changed : { error: "Denied" },
        status,
      );
      await waitFor(() =>
        expect(worker.textContent).toContain("Choose a worker"),
      );
      await act(async () => {
        press("Start case");
      });
      expect(sent).not.toHaveBeenCalled();
      await within(dialog).findByText("Choose who this case is about.");
      expect(purpose).toHaveProperty("value", PURPOSE);

      await reloadDirectory(directory);
      await waitFor(() => expect(worker).toHaveProperty("disabled", false));
      expect(worker.textContent).toContain("Choose a worker");
      press("Start case");
      expect(sent).not.toHaveBeenCalled();

      fireEvent.click(worker);
      fireEvent.click(
        await screen.findByRole("option", { name: "Wes Worker" }),
      );
      press("Start case");
      await waitFor(() =>
        expect(sent).toHaveBeenCalledExactlyOnceWith(
          `POST ${API}/intakes/${INTAKE}/case`,
          expect.objectContaining({ personnelId: id("d2"), purpose: PURPOSE }),
        ),
      );
    },
  );

  it("keeps an explicit choice when the selected worker remains on the refreshed list", async () => {
    const { worker } = await chooseWorker();
    await reloadDirectory({
      ...directory,
      personnel: directory.personnel.slice(0, 1),
      personnelTotal: 1,
    });
    expect(worker.textContent).toContain("Willa Worker");
    press("Start case");
    await waitFor(() =>
      expect(sent).toHaveBeenCalledExactlyOnceWith(
        `POST ${API}/intakes/${INTAKE}/case`,
        expect.objectContaining({ personnelId: WORKER, purpose: PURPOSE }),
      ),
    );
  });

  it("offers another try when the workers do not load, and says when the list is cut", async () => {
    answer(`GET ${API}/dashboard`, { error: "x" }, 500);
    show(<SealedIntakeView intakeId={INTAKE} />);
    await screen.findByText(SECRET);
    press("Start a sealed case");
    const dialog = await screen.findByRole("dialog");

    const again = await within(dialog).findByRole("button", {
      name: "Load the workers again",
    });

    answer(`GET ${API}/dashboard`, { ...directory, personnelTotal: 900 });
    fireEvent.click(again);
    await waitFor(() =>
      expect(dialog.textContent).toContain("Only the newest 2 of 900 workers"),
    );
  });
});

describe("who receives conversations from Support", () => {
  const people = [
    {
      user_id: YOU,
      name: "Cam Carer",
      is_you: true,
      has_access: true,
      receives: false,
      named_at: null,
      named_by_name: null,
    },
    {
      user_id: OTHER,
      name: "Rae Receiver",
      is_you: false,
      has_access: false,
      receives: true,
      named_at: AT,
      named_by_name: "Lee Lead",
    },
  ];

  it("says when nobody can receive now, and names a person with one switch", async () => {
    answer(`GET ${API}/receiving`, { people });
    show(<SupportReceivers />);

    const yours = await screen.findByRole("switch", {
      name: "Cam Carer (you)",
    });

    expect(yours.getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).toContain("Nobody can receive one now");
    expect(document.body.textContent).toContain("no Member Care access");
    expect(document.body.textContent).toContain("Chosen by Lee Lead");
    answer(`PUT ${API}/receiving`, { changed: true });
    answer(`GET ${API}/receiving`, {
      people: [
        {
          ...people[0],
          receives: true,
          named_at: AT,
          named_by_name: "Cam Carer",
        },
        people[1],
      ],
    });
    fireEvent.click(yours);
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: "Cam Carer (you)" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(sent).toHaveBeenCalledExactlyOnceWith(`PUT ${API}/receiving`, {
      userId: YOU,
      receives: true,
    });
    expect(document.body.textContent).not.toContain(
      "Nobody can receive one now",
    );
  });

  it("keeps the receivers on a failed refresh and retries in place", async () => {
    answer(`GET ${API}/receiving`, { people });
    show(<SupportReceivers />);

    const yours = await screen.findByRole("switch", {
      name: "Cam Carer (you)",
    });

    answer(`GET ${API}/receiving`, { error: "Unavailable" }, 503);
    comeBack();

    const notice = await screen.findByRole("alert");
    expect(notice.textContent).toMatch(/may be out of date/i);
    expect(yours.isConnected).toBe(true);
    expect(yours.getAttribute("aria-checked")).toBe("false");

    answer(`GET ${API}/receiving`, {
      people: [{ ...people[0], receives: true }, people[1]],
    });
    fireEvent.click(within(notice).getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(yours.getAttribute("aria-checked")).toBe("true"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps what is stored on the switch when a change fails", async () => {
    answer(`GET ${API}/receiving`, { people });
    answer(`PUT ${API}/receiving`, { error: "x" }, 500);
    show(<SupportReceivers />);
    fireEvent.click(
      await screen.findByRole("switch", { name: "Cam Carer (you)" }),
    );
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: "Cam Carer (you)" })
          .getAttribute("aria-checked"),
      ).toBe("false"),
    );
  });
});

describe("a sealed case that began with a conversation", () => {
  it("lists it with a mark for a new reply, and shows nothing without one", async () => {
    answer(`GET ${API}/sealed-cases/${CASE}/intakes`, {
      items: [{ ...waiting, new_reply: true }],
    });
    const { unmount } = show(<CaseIntakes caseId={CASE} />);

    const section = await screen.findByRole("region", {
      name: "Conversations from Support",
    });

    expect(section.textContent).toContain("New reply");
    expect(within(section).getByRole("link").getAttribute("href")).toBe(
      `/care/intakes/${INTAKE}`,
    );
    unmount();
    getQueryClient().clear();
    answer(`GET ${API}/sealed-cases/${CASE}/intakes`, { items: [] });
    const { container } = show(<CaseIntakes caseId={CASE} />);
    await waitFor(() => expect(kept()).toContain('"items":[]'));
    expect(container.textContent).toBe("");
  });

  it.each([
    ["intake_transferred", "Ada handed over a conversation from Support"],
    ["intake_opened", "Ada opened the conversation from Support"],
    [
      "intake_opened_in_emergency",
      "Ada opened the conversation from Support with emergency access",
    ],
    ["intake_closed", "Ada closed the conversation from Support"],
    ["intake_reopened", "Ada reopened the conversation from Support"],
    ["intake_linked", "Ada started this case from the conversation"],
  ] as const)("says %s in words", (action, words) => {
    expect(
      logSentence({
        id: INTAKE,
        action,
        actor_name: "Ada",
        person_name: null,
        care_role: null,
        file_name: null,
        logged_at: AT,
      }),
    ).toBe(words);
  });
});
