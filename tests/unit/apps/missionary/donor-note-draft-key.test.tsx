// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "sonner";
import { z } from "zod";
import { getQueryClient, QueryProvider } from "@asym/database/providers";

import { DonorsPageActivityDialogs } from "../../../../apps/missionary/app/donors/donors-page-dialogs";
import { DonorsPageDetailOverview } from "../../../../apps/missionary/app/donors/donors-page-detail-overview";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const sent: { donor: string; key: string | null; body: string }[] = [];
let replies: (() => Promise<Response>)[] = [];
let partnerReads = 0;
let client: ReturnType<typeof getQueryClient>;

function donor(index: number): Donor {
  return {
    id: `donor-${index}`,
    name: `Partner ${index}`,
    initials: "PT",
    type: "Person",
    status: "Active",
    total_given: null,
    last_gift_date: null,
    last_gift_amount: null,
    frequency: "One-time",
    email: "partner@example.test",
    phone: "",
    preferred_contact: "email",
    location: "Test City",
    address: {},
    joined_date: "2026-01-01T00:00:00.000Z",
    tags: [],
    score: 0,
    activities: [],
    recurring_donations: [],
    has_active_pledge: false,
    is_anonymous: false,
    own_partner: true,
    can_edit: true,
  };
}

const transport = vi.fn(async (path: string, init: RequestInit) => {
  const method = init.method ?? "GET";

  if (method === "GET" && path === "/api/auth/session?profile=1") {
    const email = "staff@example.test";

    return Response.json({
      user: { id: "user-1", email },
      profile: {
        id: "missionary-1",
        user_id: "user-1",
        email,
        first_name: null,
        last_name: null,
        display_name: null,
        avatar_url: null,
      },
    });
  }

  if (method === "GET" && path.startsWith("/api/missionary/donors?")) {
    partnerReads += 1;

    return Response.json({
      donors: [donor(1), donor(2)],
      hasMore: false,
      nextOffset: null,
    });
  }

  if (method === "GET" && path.startsWith("/api/missionary/recurring")) {
    return Response.json({ support: [] });
  }

  const activity = /^\/api\/missionary\/donors\/([^/]+)\/activities$/.exec(
    path,
  );

  if (method === "POST" && activity) {
    sent.push({
      donor: activity[1] ?? "",
      key: new Headers(init.headers).get("idempotency-key"),
      body: z.string().parse(init.body),
    });
    const reply = replies.shift();

    return reply ? await reply() : Response.json({ ok: true }, { status: 201 });
  }

  throw new Error(`Unexpected partner request: ${method} ${path}`);
});

function Probe() {
  const view = useDonorsPageViewFields();

  return (
    <>
      <button type="button" onClick={() => view.donors.selectById("donor-1")}>
        Select first partner
      </button>
      <button type="button" onClick={() => view.donors.selectById("donor-2")}>
        Select second partner
      </button>
      <button type="button" onClick={() => view.noteComposer.open("note")}>
        Open note dialog
      </button>
    </>
  );
}

function Page({ dialog = false }: { dialog?: boolean }) {
  return (
    <QueryProvider>
      <DonorsPageViewProvider>
        <Probe />
        {dialog ? <DonorsPageActivityDialogs /> : <DonorsPageDetailOverview />}
      </DonorsPageViewProvider>
    </QueryProvider>
  );
}

async function mount(dialog = false) {
  const view = render(<Page dialog={dialog} />);
  await waitFor(() =>
    expect(
      client.getQueryData(["donors", "missionary", "missionary-1", "redacted"]),
    ).toBeDefined(),
  );

  return view;
}

const choose = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

const type = (text: string) =>
  fireEvent.change(screen.getByLabelText("Activity note"), {
    target: { value: text },
  });

const post = async () => {
  const before = sent.length;
  fireEvent.click(screen.getByRole("button", { name: /Post/ }));
  await waitFor(() => expect(sent).toHaveLength(before + 1));
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: /Post/ })
        .getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
};

const dropped = () => Promise.reject(new TypeError("network dropped"));

const refused = (status: number, body: { error: string; code?: string }) =>
  replies.push(() => Promise.resolve(Response.json(body, { status })));

const EARLIER_VERSION_SAVED = {
  code: "idempotency_conflict",
  error: "An earlier version of this note was already saved.",
};

const earlierVersionSaved = () => refused(409, EARLIER_VERSION_SAVED);

const noteText = () =>
  screen.getByLabelText<HTMLTextAreaElement>("Activity note").value;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(6000);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(6000);
  vi.spyOn(console, "error").mockImplementation(() => {});
  client = getQueryClient();
  client.clear();
  sent.length = 0;
  replies = [];
  partnerReads = 0;
  vi.stubGlobal("fetch", transport);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: !query.includes("max-width"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  client.clear();
});

describe("partner note submission key is scoped to one draft (ISM-06, #3339)", () => {
  const deferred = () => {
    let answer: (value: Response) => void = () => {};

    replies.push(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );

    const settle = async (response: Response) => {
      await act(async () => {
        answer(response);
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: /Post/ })
            .getAttribute("aria-disabled"),
        ).not.toBe("true"),
      );
    };

    return {
      succeed: () => settle(Response.json({ ok: true }, { status: 201 })),
      meetEarlierVersion: () =>
        settle(Response.json(EARLIER_VERSION_SAVED, { status: 409 })),
    };
  };

  const press = async () => {
    const before = sent.length;
    fireEvent.click(screen.getByRole("button", { name: /Post/ }));
    await waitFor(() => expect(sent).toHaveLength(before + 1));
  };

  it("a retry of the same draft after a lost answer keeps the key", async () => {
    await mount();
    choose("Select first partner");
    type("Called");
    replies.push(dropped);
    await post();
    await post();

    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[1]?.key).toBe(sent[0]?.key);
  });

  it("after an uncertain save, a discarded draft does not lend its key to a new draft with the same partner and words", async () => {
    await mount();
    choose("Select first partner");
    type("Visited");
    replies.push(dropped);
    await post();
    choose("Select second partner");
    choose("Select first partner");
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("Activity note").value,
    ).toBe("");
    type("Visited");
    await post();

    expect(sent.map((entry) => entry.donor)).toEqual(["donor-1", "donor-1"]);
    expect(sent[1]?.body).toBe(sent[0]?.body);
    expect(sent[1]?.key).not.toBe(sent[0]?.key);
  });

  it("after an uncertain save, leaving the Partners page and coming back starts a new draft with a new key", async () => {
    const first = await mount();
    choose("Select first partner");
    type("Prayed");
    replies.push(dropped);
    await post();
    first.unmount();
    client.clear();

    await mount();
    choose("Select first partner");
    type("Prayed");
    await post();

    expect(sent[1]?.key).not.toBe(sent[0]?.key);
  });

  it("a 5xx or a refusal keeps the draft's key, because neither shows whether an earlier try was stored", async () => {
    await mount();
    choose("Select first partner");
    type("Wrote");
    refused(503, { error: "x" });
    refused(403, { error: "x" });
    await post();
    await post();
    await post();

    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(sent.map((entry) => entry.key)).size).toBe(1);
  });

  it("changing the words of a draft after an uncertain save sends the same key; when the first try was stored, the page says so, reads the partner again, keeps the words and only then takes a new key", async () => {
    const warned = vi.spyOn(toast, "warning");
    await mount();
    choose("Select first partner");
    type("Met");
    replies.push(dropped);
    await post();
    type("Met for lunch");
    earlierVersionSaved();
    const readsBefore = partnerReads;
    await post();

    expect(sent[1]?.key).toBe(sent[0]?.key);
    expect(warned).toHaveBeenCalledTimes(2);
    expect(warned).toHaveBeenLastCalledWith(
      "An earlier version of this note was already saved.",
      { description: "Check the activity list before you save again." },
    );
    await waitFor(() => expect(partnerReads).toBeGreaterThan(readsBefore));
    expect(noteText()).toBe("Met for lunch");

    await post();
    expect(sent[2]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[2]?.key).not.toBe(sent[0]?.key);
    expect(sent[2]?.body).toBe(sent[1]?.body);
  });

  it("changing the type of a draft after an uncertain save sends the same key", async () => {
    await mount();
    choose("Select first partner");
    type("Met");
    replies.push(dropped);
    await post();
    fireEvent.click(screen.getByRole("button", { name: "Meeting" }));
    await post();

    expect(sent[1]?.body).not.toBe(sent[0]?.body);
    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[1]?.key).toBe(sent[0]?.key);
  });

  it.each([
    ["a lost answer", dropped],
    [
      "a 5xx",
      () => Promise.resolve(Response.json({ error: "x" }, { status: 502 })),
    ],
  ])(
    "%s says that the note may have been saved, not that it failed, reads the partner again and keeps the words",
    async (_label, reply) => {
      const warned = vi.spyOn(toast, "warning");
      const failed = vi.spyOn(toast, "error");
      await mount();
      choose("Select first partner");
      type("Met");
      replies.push(reply);
      const readsBefore = partnerReads;
      await post();

      expect(warned).toHaveBeenCalledExactlyOnceWith(
        "The note may have been saved.",
        { description: "Check the activity list before you save again." },
      );
      await waitFor(() => expect(partnerReads).toBeGreaterThan(readsBefore));
      expect(failed).not.toHaveBeenCalled();
      expect(noteText()).toBe("Met");
    },
  );

  it.each([400, 403, 404, 409])(
    "a %i that names no used key says that the note failed, and the next try sends the same key",
    async (status) => {
      const warned = vi.spyOn(toast, "warning");
      const failed = vi.spyOn(toast, "error");
      await mount();
      choose("Select first partner");
      type("Met");
      refused(status, { error: "x" });
      await post();

      expect(failed).toHaveBeenCalledExactlyOnceWith("Failed to add activity");
      expect(warned).not.toHaveBeenCalled();
      expect(noteText()).toBe("Met");

      await post();
      expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
      expect(sent[1]?.key).toBe(sent[0]?.key);
    },
  );

  it("words typed while Post is pending survive an answer that an earlier version was saved, and go out under a new key", async () => {
    await mount();
    choose("Select first partner");
    type("Met");
    const reply = deferred();
    await press();
    type("Met for lunch");
    await reply.meetEarlierVersion();

    expect(noteText()).toBe("Met for lunch");
    await post();
    expect(sent[1]?.body).toContain("Met for lunch");
    expect(sent[1]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[1]?.key).not.toBe(sent[0]?.key);
  });

  it("an answer that an earlier version was saved leaves the draft of the partner opened since as it is, with its key", async () => {
    const minted = vi.spyOn(crypto, "randomUUID");
    await mount();
    choose("Select first partner");
    type("Met");
    const reply = deferred();
    await press();
    choose("Select second partner");
    type("Called");
    const draftKey: unknown = minted.mock.results.at(-1)?.value;
    await reply.meetEarlierVersion();

    expect(noteText()).toBe("Called");
    await post();
    expect(sent[1]?.donor).toBe("donor-2");
    expect(sent[1]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[1]?.key).toBe(draftKey);
    expect(sent[1]?.key).not.toBe(sent[0]?.key);
  });

  it("the same words again after a confirmed save are a new note under a new key", async () => {
    await mount();
    choose("Select first partner");
    type("Thanked");
    await post();
    type("Thanked");
    await post();

    expect(sent[1]?.key).not.toBe(sent[0]?.key);
  });

  it("two Post presses before React re-renders send one key", async () => {
    await mount();
    choose("Select first partner");
    type("Emailed");
    const button = screen.getByRole("button", { name: /Post/ });

    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    await act(async () => {
      await Promise.resolve();
    });

    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(sent.map((entry) => entry.key)).size).toBe(1);
  });

  it("a confirmed save of an unchanged draft empties the composer", async () => {
    await mount();
    choose("Select first partner");
    type("Called");
    const reply = deferred();
    await press();
    await reply.succeed();

    expect(noteText()).toBe("");
  });

  it("words typed while Post is pending survive its confirmed save", async () => {
    await mount();
    choose("Select first partner");
    type("Called");
    const reply = deferred();
    await press();
    type("Called again tomorrow");
    await reply.succeed();

    expect(noteText()).toBe("Called again tomorrow");
    await post();
    expect(sent[1]?.key).not.toBe(sent[0]?.key);
  });

  it("a type switched while Post is pending survives its confirmed save, with the words", async () => {
    await mount();
    choose("Select first partner");
    type("Called");
    const reply = deferred();
    await press();
    fireEvent.click(screen.getByRole("button", { name: "Meeting" }));
    await reply.succeed();

    expect(noteText()).toBe("Called");
    expect(
      screen
        .getByRole("button", { name: "Meeting" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("a new draft with the same words, started while Post is pending, survives its confirmed save and is its own note", async () => {
    await mount();
    choose("Select first partner");
    type("Visited");
    const reply = deferred();
    await press();
    choose("Select second partner");
    choose("Select first partner");
    type("Visited");
    await reply.succeed();

    expect(noteText()).toBe("Visited");
    await post();
    expect(sent[1]?.key).not.toBe(sent[0]?.key);
  });

  it("closing and reopening the note dialog after a lost answer retries the same draft under its key", async () => {
    await mount(true);
    choose("Select first partner");
    choose("Open note dialog");
    fireEvent.change(await screen.findByLabelText("Activity note"), {
      target: { value: "Met" },
    });
    replies.push(dropped);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Save" })
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByLabelText("Activity note")).toBeNull(),
    );
    choose("Open note dialog");
    expect(
      (await screen.findByLabelText<HTMLTextAreaElement>("Activity note"))
        .value,
    ).toBe("Met");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(2));

    expect(sent[1]?.key).toBe(sent[0]?.key);
  });
});
