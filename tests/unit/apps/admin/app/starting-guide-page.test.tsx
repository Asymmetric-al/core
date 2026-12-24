// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import StartingGuidePage from "../../../../../apps/admin/app/(app)/settings/starting-guide/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { ShellNavigationProvider } from "../../../../../apps/admin/components/studio/shell-navigation-guard";

import type {
  GuideContent,
  GuideStanding,
} from "@asym/api/starting-guide/answer";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ROUTE = "/api/admin/starting-guide";

const NEVER: GuideStanding = {
  revision: 0,
  state: "not_offered",
  releaseNumber: null,
  publishedAt: null,
  disabledAt: null,
  draftSavedAt: null,
  unpublishedChanges: false,
};

const OFFERED: GuideStanding = {
  revision: 2,
  state: "available",
  releaseNumber: 1,
  publishedAt: "2026-12-23T01:00:00Z",
  disabledAt: null,
  draftSavedAt: "2026-12-23T00:59:00Z",
  unpublishedChanges: false,
};

const DISABLED: GuideStanding = {
  ...OFFERED,
  revision: 3,
  state: "disabled",
  releaseNumber: null,
  publishedAt: null,
  disabledAt: "2026-12-23T02:00:00Z",
};

const GUIDE: GuideContent = {
  title: "Your first month",
  introduction: "Welcome.",
  suggestions: [
    { heading: "Say hello", advice: "Write to one partner." },
    { heading: "Rest", advice: "Take a day off." },
  ],
};

const command = z.looseObject({
  commandId: z.uuid(),
  action: z.string().optional(),
  expectedRevision: z.number().optional(),
  releaseNumber: z.number().optional(),
  draft: z.unknown().optional(),
});

interface StoredGuide {
  standing: GuideStanding;
  draft: GuideContent | null;
}

const stored: StoredGuide = {
  standing: NEVER,
  draft: null,
};

const sent: z.infer<typeof command>[] = [];
const write = vi.fn<() => Promise<Response>>();
const read = vi.fn<() => Promise<Response>>();

const changed =
  (
    standing: Partial<GuideStanding>,
    outcome: "applied" | "exact_replay" = "applied",
  ) =>
  () => {
    stored.standing = { ...stored.standing, ...standing };

    return Promise.resolve(
      Response.json({ outcome, standing: stored.standing }),
    );
  };

const stale = (standing: Partial<GuideStanding>) => () => {
  stored.standing = { ...stored.standing, ...standing };

  return Promise.resolve(
    Response.json(
      { code: "stale", error: "It changed.", standing: stored.standing },
      { status: 409 },
    ),
  );
};

const refused = (status: number, code: string, error = "Refused.") =>
  Promise.resolve(Response.json({ code, error }, { status }));

const answered = () => Promise.resolve(Response.json(stored));
const unreadable = () => refused(503, "unavailable");

let client: QueryClient;

const push = vi.fn<(href: string) => void>();

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push,
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "starting-guide-test",
};

beforeEach(() => {
  stored.standing = NEVER;
  stored.draft = null;
  sent.length = 0;
  write.mockReset();
  read.mockReset();
  read.mockImplementation(answered);
  client = new QueryClient();
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Response.json({
        user: { id: "staff", email: "staff@example.test" },
      });
    }

    if (url !== ROUTE) {
      throw new Error(`Unexpected route ${url}`);
    }

    if (init?.method === "PUT" || init?.method === "POST") {
      sent.push(command.parse(JSON.parse(z.string().parse(init.body))));

      return await write();
    }

    return await read();
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  push.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(capabilities = ["workspace_guide.manage"]) {
  return render(
    <AppRouterContext value={router}>
      <QueryClientProvider client={client}>
        <MCProvider
          initialState={createMCBootstrapState({
            userId: "staff",
            tenantId: "11111111-1111-4111-8111-111111111111",
            email: "staff@example.test",
            role: "admin",
            capabilities,
          })}
        >
          <ShellNavigationProvider>
            <a href="/crm">CRM</a>
            <StartingGuidePage />
          </ShellNavigationProvider>
        </MCProvider>
      </QueryClientProvider>
    </AppRouterContext>,
  );
}

const isDisabled = (button: HTMLElement) =>
  button.getAttribute("aria-disabled") === "true" ||
  button.hasAttribute("disabled");

function type(field: HTMLElement, value: string) {
  fireEvent.change(field, { target: { value } });
}

async function showOffered() {
  stored.standing = OFFERED;
  stored.draft = GUIDE;
  const view = show();
  await view.findByDisplayValue("Your first month");

  return view;
}

const press = (view: ReturnType<typeof show>, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

const unconfirmed = () => refused(503, "unavailable");

const ELSEWHERE = "The guide was changed somewhere else";

const NEUTRAL =
  "Your earlier change went through. The guide’s present state is shown above.";

describe("AL-2147: the starting guide page", () => {
  it("starts as Not offered, with nothing to publish and no example text (AC28-R40-01)", async () => {
    const view = show();
    const title = await view.findByLabelText("Title");
    expect(view.getByText("Not offered")).toBeTruthy();
    expect(title).toHaveProperty("value", "");
    expect(view.queryByLabelText("Heading")).toBeNull();
    expect(isDisabled(view.getByRole("button", { name: "Publish" }))).toBe(
      true,
    );
    expect(view.queryByRole("button", { name: "Disable" })).toBeNull();
  });

  it("writes, saves, then publishes what was saved", async () => {
    const view = show();
    type(await view.findByLabelText("Title"), "Your first month");
    fireEvent.click(view.getByRole("button", { name: "Add suggestion" }));
    expect(document.activeElement).toBe(view.getByLabelText("Heading"));
    type(view.getByLabelText("Heading"), "Say hello");
    type(view.getByLabelText("Advice"), "Write to one partner.");

    const publish = view.getByRole("button", { name: "Publish" });
    expect(isDisabled(publish)).toBe(true);
    const reason = publish.getAttribute("aria-describedby") ?? "";
    expect(document.querySelector(`[id="${reason}"]`)?.textContent).toBe(
      "Save your draft before you publish.",
    );

    write.mockImplementationOnce(
      changed({
        revision: 1,
        draftSavedAt: "2026-12-23T01:00:00Z",
        unpublishedChanges: true,
      }),
    );
    fireEvent.click(view.getByRole("button", { name: "Save draft" }));
    await view.findByText("Draft saved.");
    expect(view.getByText("Unpublished changes")).toBeTruthy();
    expect(view.getByText("Not offered")).toBeTruthy();

    write.mockImplementationOnce(changed(OFFERED));
    fireEvent.click(view.getByRole("button", { name: "Publish" }));
    await view.findByText("Published. Missionaries can read it now.");
    expect(view.getByText("Available")).toBeTruthy();
    expect(view.queryByText("Unpublished changes")).toBeNull();
    expect(sent).toMatchObject([
      {
        expectedRevision: 0,
        draft: {
          title: "Your first month",
          introduction: "",
          suggestions: [
            { heading: "Say hello", advice: "Write to one partner." },
          ],
        },
      },
      { action: "publish", expectedRevision: 1 },
    ]);
  });

  it("says why an unfinished saved draft cannot be published", async () => {
    stored.standing = { ...NEVER, revision: 1, unpublishedChanges: true };
    stored.draft = {
      ...GUIDE,
      suggestions: [{ heading: "Say hello", advice: " " }],
    };
    const view = show();
    await expect(
      view.findByText(
        "Give every suggestion a heading and advice before you publish.",
      ),
    ).resolves.toBeTruthy();
  });

  it("keeps the state apart from changes that are not published", async () => {
    stored.standing = { ...OFFERED, unpublishedChanges: true };
    stored.draft = GUIDE;
    const view = show();
    await expect(view.findByText("Available")).resolves.toBeTruthy();
    expect(view.getByText("Unpublished changes")).toBeTruthy();
  });

  it("disables the release it showed and offers it again", async () => {
    const view = await showOffered();
    write.mockImplementationOnce(changed(DISABLED));
    fireEvent.click(view.getByRole("button", { name: "Disable" }));
    await view.findByText("Disabled. Missionaries no longer see it.");
    expect(view.getByDisplayValue("Your first month")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Disable" })).toBeNull();

    write.mockImplementationOnce(changed({ ...OFFERED, revision: 4 }));
    fireEvent.click(view.getByRole("button", { name: "Offer again" }));
    await view.findByText("Published. Missionaries can read it now.");
    expect(sent).toMatchObject([
      { action: "disable", releaseNumber: 1 },
      { action: "publish", expectedRevision: 3 },
    ]);
  });

  it("moves a suggestion by button, keeps focus on it and says where it is now", async () => {
    const view = await showOffered();
    const down = view.getByRole("button", { name: "Move Say hello down" });
    down.focus();
    fireEvent.click(down);
    expect(
      view
        .getAllByLabelText("Heading")
        .map((field) => ("value" in field ? field.value : null)),
    ).toEqual(["Rest", "Say hello"]);
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: "Move Say hello down" }),
    );
    expect(view.getByText("Say hello is now 2 of 2.")).toBeTruthy();
  });

  it("removes a suggestion and puts it back where it was", async () => {
    const view = await showOffered();
    fireEvent.click(view.getByRole("button", { name: "Remove Say hello" }));
    expect(view.queryByDisplayValue("Say hello")).toBeNull();
    const undo = view.getByRole("button", { name: "Undo" });
    expect(document.activeElement).toBe(undo);
    fireEvent.click(undo);
    const [first] = view.getAllByLabelText("Heading");
    expect(first).toHaveProperty("value", "Say hello");
    expect(document.activeElement).toBe(first);
  });

  it("previews what was typed, unsaved, in the words a missionary reads", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "A new title");
    fireEvent.click(view.getByRole("tab", { name: "Preview" }));
    const preview = await view.findByRole("region", { name: "Preview" });
    expect(
      within(preview).getByRole("heading", { name: "A new title" }),
    ).toBeTruthy();
    expect(preview.textContent).toContain(
      "Choose what helps you today. You can use these suggestions in any order and return whenever you need them.",
    );
    expect(sent).toEqual([]);
  });

  it("counts characters and will not save a field that is too long", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "🙂".repeat(120));
    expect(view.getByText("120 of 120 characters")).toBeTruthy();
    expect(isDisabled(view.getByRole("button", { name: "Save draft" }))).toBe(
      false,
    );
    type(view.getByLabelText("Title"), "x".repeat(122));
    expect(
      view.getByText("122 of 120 characters. Shorten this by 2 to save."),
    ).toBeTruthy();
    expect(isDisabled(view.getByRole("button", { name: "Save draft" }))).toBe(
      true,
    );
  });

  it("keeps what was typed when somebody else changed the guide, and loads theirs on request (AC28-C43-03)", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "Mine");
    write.mockImplementationOnce(stale({ revision: 5 }));
    fireEvent.click(view.getByRole("button", { name: "Save draft" }));
    await view.findByText("The guide was changed somewhere else");
    expect(view.getByLabelText("Title")).toHaveProperty("value", "Mine");

    stored.standing = { ...OFFERED, revision: 5 };
    stored.draft = { ...GUIDE, title: "Theirs" };
    const load = view.getByRole("button", { name: "Load the newer version" });
    load.focus();
    fireEvent.click(load);
    await view.findByDisplayValue("Theirs");
    expect(view.queryByText("The guide was changed somewhere else")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        view.getByRole("heading", { level: 1, name: "Starting guide" }),
      ),
    );
  });

  it("repeats the same command after an answer it could not read, and a new one after a refusal", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "Changed");
    write.mockImplementationOnce(unconfirmed);
    press(view, "Save draft");
    await view.findByText("The change isn’t confirmed");
    write.mockReturnValueOnce(refused(400, "invalid", "Too odd."));
    press(view, "Save draft");
    await view.findByText("Too odd.");
    write.mockReturnValueOnce(refused(400, "invalid", "Still odd."));
    press(view, "Save draft");
    await view.findByText("Still odd.");
    const [first, second, third] = sent.map(({ commandId }) => commandId);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it.each(["Save draft", "Disable"])(
    "still repeats an unconfirmed %s after a refusal of the session",
    async (name) => {
      const view = await showOffered();

      if (name === "Save draft") {
        type(view.getByLabelText("Title"), "Changed");
      }

      write.mockImplementationOnce(unconfirmed);
      press(view, name);
      await view.findByText("The change isn’t confirmed");
      write.mockReturnValueOnce(refused(401, "forbidden", "Sign in again."));
      press(view, name);
      await view.findByText("Sign in again.");
      press(view, name);
      await waitFor(() => expect(sent).toHaveLength(3));
      expect(new Set(sent.map(({ commandId }) => commandId)).size).toBe(1);
    },
  );

  it("says nothing false when a repeated Disable finds a newer release offered (AC28-R40-03)", async () => {
    const view = await showOffered();
    write.mockImplementationOnce(unconfirmed);
    press(view, "Disable");
    await view.findByText("The change isn’t confirmed");
    write.mockImplementationOnce(
      changed({ revision: 5, releaseNumber: 2 }, "exact_replay"),
    );
    press(view, "Disable");
    await view.findByText(NEUTRAL);
    expect(view.getByText("Available")).toBeTruthy();
    expect(view.queryByText(/no longer see it/)).toBeNull();
    expect(view.getByText(ELSEWHERE)).toBeTruthy();
    expect(sent[1]?.commandId).toBe(sent[0]?.commandId);

    write.mockImplementationOnce(changed({ ...DISABLED, revision: 6 }));
    press(view, "Disable");
    await view.findByText("Disabled. Missionaries no longer see it.");
    expect(sent[2]).toMatchObject({ action: "disable", releaseNumber: 2 });
  });

  it("says nothing false when a repeated Publish finds the guide disabled (AC28-C45-04)", async () => {
    stored.standing = { ...OFFERED, unpublishedChanges: true };
    stored.draft = GUIDE;
    const view = show();
    await view.findByDisplayValue("Your first month");
    write.mockImplementationOnce(unconfirmed);
    press(view, "Publish changes");
    await view.findByText("The change isn’t confirmed");
    write.mockImplementationOnce(
      changed({ ...DISABLED, revision: 4 }, "exact_replay"),
    );
    press(view, "Publish changes");
    await view.findByText(NEUTRAL);
    expect(view.getByText("Disabled")).toBeTruthy();
    expect(view.queryByText(/can read it now/)).toBeNull();
    expect(isDisabled(view.getByRole("button", { name: "Offer again" }))).toBe(
      true,
    );
  });

  it("goes on from a repeated Disable when nobody else changed the guide", async () => {
    const view = await showOffered();
    write.mockImplementationOnce(unconfirmed);
    press(view, "Disable");
    await view.findByText("The change isn’t confirmed");
    write.mockImplementationOnce(changed(DISABLED, "exact_replay"));
    press(view, "Disable");
    await view.findByText(NEUTRAL);
    expect(view.queryByText(ELSEWHERE)).toBeNull();
    write.mockImplementationOnce(changed({ ...OFFERED, revision: 4 }));
    press(view, "Offer again");
    await view.findByText("Published. Missionaries can read it now.");
    expect(sent[2]).toMatchObject({ action: "publish", expectedRevision: 3 });
  });

  it("never takes over a colleague's unseen draft with a Disable (AC28-C43-03, AC28-C45-03)", async () => {
    const view = await showOffered();
    write.mockImplementationOnce(
      changed({ ...DISABLED, revision: 4, unpublishedChanges: true }),
    );
    press(view, "Disable");
    await view.findByText("Disabled. Missionaries no longer see it.");
    expect(view.getByText(ELSEWHERE)).toBeTruthy();
    press(view, "Offer again");
    type(view.getByLabelText("Title"), "Mine");
    press(view, "Save draft");
    press(view, "Offer again");
    expect(isDisabled(view.getByRole("button", { name: "Save draft" }))).toBe(
      true,
    );
    expect(sent).toHaveLength(1);

    stored.draft = { ...GUIDE, title: "Theirs" };
    press(view, "Load the newer version");
    await view.findByDisplayValue("Theirs");
    write.mockImplementationOnce(changed({ ...OFFERED, revision: 5 }));
    press(view, "Offer again");
    await view.findByText("Published. Missionaries can read it now.");
    expect(sent[1]).toMatchObject({ action: "publish", expectedRevision: 4 });
  });

  it("disables a newer release only on a second press, and keeps unsaved text (AC28-R40-02)", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "Mine");
    write.mockImplementationOnce(stale({ revision: 4, releaseNumber: 2 }));
    press(view, "Disable");
    await view.findByText(
      "A newer version was published since. Press Disable again to stop offering it.",
    );
    expect(sent).toHaveLength(1);
    expect(view.getByLabelText("Title")).toHaveProperty("value", "Mine");
    expect(isDisabled(view.getByRole("button", { name: "Save draft" }))).toBe(
      true,
    );

    write.mockImplementationOnce(changed({ ...DISABLED, revision: 5 }));
    press(view, "Disable");
    await view.findByText("Disabled. Missionaries no longer see it.");
    expect(sent).toMatchObject([
      { action: "disable", releaseNumber: 1 },
      { action: "disable", releaseNumber: 2 },
    ]);
    expect(sent[1]?.commandId).not.toBe(sent[0]?.commandId);
    expect(view.getByLabelText("Title")).toHaveProperty("value", "Mine");
    expect(view.getByText(ELSEWHERE)).toBeTruthy();
  });

  it("shows that a colleague already disabled the guide", async () => {
    const view = await showOffered();
    write.mockImplementationOnce(stale(DISABLED));
    press(view, "Disable");
    await view.findByText("The guide is already disabled.");
    expect(view.getByText("Disabled")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Disable" })).toBeNull();
  });

  it("offers Disable once a refusal shows that a colleague published", async () => {
    const view = show();
    type(await view.findByLabelText("Title"), "Mine");
    write.mockImplementationOnce(stale(OFFERED));
    press(view, "Save draft");
    await view.findByText(ELSEWHERE);
    expect(view.getByText("Available")).toBeTruthy();
    expect(view.getByRole("button", { name: "Disable" })).toBeTruthy();
    expect(view.getByLabelText("Title")).toHaveProperty("value", "Mine");
  });

  it("disables while the form holds text too long to save (AC28-R40-02)", async () => {
    const view = await showOffered();
    const long = "x".repeat(130);
    type(view.getByLabelText("Title"), long);
    expect(isDisabled(view.getByRole("button", { name: "Save draft" }))).toBe(
      true,
    );
    write.mockImplementationOnce(changed(DISABLED));
    press(view, "Disable");
    await view.findByText("Disabled. Missionaries no longer see it.");
    expect(sent).toMatchObject([{ action: "disable", releaseNumber: 1 }]);
    expect(view.getByLabelText("Title")).toHaveProperty("value", long);
  });

  it("finishes an unconfirmed save before it saves newer text", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "One");
    write.mockImplementationOnce(unconfirmed);
    press(view, "Save draft");
    await view.findByText("The change isn’t confirmed");
    type(view.getByLabelText("Title"), "Two");
    write
      .mockImplementationOnce(
        changed({ revision: 3, unpublishedChanges: true }, "exact_replay"),
      )
      .mockImplementationOnce(changed({ revision: 4 }));
    press(view, "Save draft");
    await view.findByText("Draft saved.");
    expect(sent).toMatchObject([
      { expectedRevision: 2, draft: { title: "One" } },
      { expectedRevision: 2, draft: { title: "One" } },
      { expectedRevision: 3, draft: { title: "Two" } },
    ]);
    expect(sent[1]?.commandId).toBe(sent[0]?.commandId);
    expect(sent[2]?.commandId).not.toBe(sent[0]?.commandId);
    expect(view.queryByText(ELSEWHERE)).toBeNull();
  });

  it("knows its own unconfirmed save again after a Disable in between", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "One");
    write.mockImplementationOnce(unconfirmed);
    press(view, "Save draft");
    await view.findByText("The change isn’t confirmed");
    write.mockImplementationOnce(changed({ ...DISABLED, revision: 4 }));
    press(view, "Disable");
    await view.findByText("Disabled. Missionaries no longer see it.");
    expect(view.queryByText(ELSEWHERE)).toBeNull();
    expect(view.getByText("Your last save isn’t confirmed")).toBeTruthy();
    write.mockImplementationOnce(changed({}, "exact_replay"));
    press(view, "Save draft");
    await view.findByText("Draft saved.");
    expect(sent[2]?.commandId).toBe(sent[0]?.commandId);
    expect(sent).toHaveLength(3);
    write.mockImplementationOnce(changed({ ...OFFERED, revision: 5 }));
    press(view, "Offer again");
    await view.findByText("Published. Missionaries can read it now.");
    expect(sent[3]).toMatchObject({ action: "publish", expectedRevision: 4 });
  });

  it("saves afresh when a Disable shows that the unconfirmed save never arrived", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "One");
    write.mockImplementationOnce(unconfirmed);
    press(view, "Save draft");
    await view.findByText("The change isn’t confirmed");
    write.mockImplementationOnce(changed(DISABLED));
    press(view, "Disable");
    await view.findByText("Disabled. Missionaries no longer see it.");
    write.mockImplementationOnce(changed({ revision: 4 }));
    press(view, "Save draft");
    await view.findByText("Draft saved.");
    expect(sent[2]).toMatchObject({ expectedRevision: 3 });
    expect(sent[2]?.commandId).not.toBe(sent[0]?.commandId);
  });

  it("settles an unconfirmed save even when the text was put back", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "One");
    write.mockImplementationOnce(unconfirmed);
    press(view, "Save draft");
    await view.findByText("The change isn’t confirmed");
    type(view.getByLabelText("Title"), GUIDE.title);
    write
      .mockImplementationOnce(changed({ revision: 3 }, "exact_replay"))
      .mockImplementationOnce(changed({ revision: 4 }));
    press(view, "Save draft");
    await view.findByText("Draft saved.");
    expect(sent[2]).toMatchObject({
      expectedRevision: 3,
      draft: { title: GUIDE.title },
    });
  });

  it("says the guide changed when a colleague saved over an unconfirmed save", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "One");
    write.mockImplementationOnce(unconfirmed);
    press(view, "Save draft");
    await view.findByText("The change isn’t confirmed");
    type(view.getByLabelText("Title"), "Two");
    write.mockImplementationOnce(stale({ revision: 4 }));
    press(view, "Save draft");
    await view.findByText(ELSEWHERE);
    expect(sent).toHaveLength(2);
    expect(view.getByLabelText("Title")).toHaveProperty("value", "Two");
  });

  it("asks staff to leave out private details", async () => {
    const view = await showOffered();
    expect(
      view.getByText(
        /Leave out private details and material you may not share\./,
      ),
    ).toBeTruthy();
  });

  it("warns before the tab closes only while something is unsaved", async () => {
    const view = await showOffered();

    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);

      return event.defaultPrevented;
    };

    expect(leave()).toBe(false);
    type(view.getByLabelText("Title"), "Changed");
    expect(leave()).toBe(true);
  });

  it("asks once before a link takes unsaved text away", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "Changed");
    fireEvent.click(view.getByRole("link", { name: "CRM" }));
    expect(view.getAllByRole("alertdialog")).toHaveLength(1);
    press(view, "Keep editing");
    expect(push).not.toHaveBeenCalled();
    expect(view.getByLabelText("Title")).toHaveProperty("value", "Changed");
    fireEvent.click(view.getByRole("link", { name: "CRM" }));
    press(view, "Discard changes");
    await waitFor(() => expect(push).toHaveBeenCalledExactlyOnceWith("/crm"));
    expect(view.queryByRole("alertdialog")).toBeNull();
  });

  it("asks before the browser's Back button takes unsaved text away", async () => {
    const go = vi.spyOn(history, "go").mockImplementation(() => {});
    const view = await showOffered();
    history.pushState({}, "", "/settings/starting-guide");

    const at = z
      .looseObject({ coreShellIndex: z.number() })
      .parse(history.state);

    const step = (coreShellIndex: number) =>
      fireEvent.popState(window, { state: { ...at, coreShellIndex } });

    type(view.getByLabelText("Title"), "Changed");
    step(at.coreShellIndex - 1);
    await waitFor(() => expect(go).toHaveBeenCalledExactlyOnceWith(1));
    step(at.coreShellIndex);
    await expect(view.findAllByRole("alertdialog")).resolves.toHaveLength(1);
    press(view, "Discard changes");
    expect(go).toHaveBeenLastCalledWith(-1);
  });

  it("offers another try when the guide cannot be read, never an empty form", async () => {
    read.mockImplementation(unreadable);
    const view = show();
    const again = await view.findByRole("button", { name: "Try again" });
    expect(view.queryByLabelText("Title")).toBeNull();
    expect(view.queryByText("Not offered")).toBeNull();
    read.mockImplementation(answered);
    fireEvent.click(again);
    await expect(view.findByLabelText("Title")).resolves.toBeTruthy();
  });

  it("asks nothing of the server without the capability", () => {
    const view = show(["accounting.view"]);
    expect(view.getByText("No access to the starting guide")).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
  });
});
