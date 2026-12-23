// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import StartingGuidePage from "../../../../../apps/admin/app/(app)/settings/starting-guide/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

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

const changed = (standing: Partial<GuideStanding>) => () => {
  stored.standing = { ...stored.standing, ...standing };

  return Promise.resolve(
    Response.json({ outcome: "applied", standing: stored.standing }),
  );
};

const refused = (status: number, code: string, error = "Refused.") =>
  Promise.resolve(Response.json({ code, error }, { status }));

const answered = () => Promise.resolve(Response.json(stored));
const unreadable = () => refused(503, "unavailable");

let client: QueryClient;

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
  vi.unstubAllGlobals();
});

function show(capabilities = ["workspace_guide.manage"]) {
  return render(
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
        <StartingGuidePage />
      </MCProvider>
    </QueryClientProvider>,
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

describe("AL-2147: the starting guide page", () => {
  it("starts as Not offered, with nothing to publish and no example text (AC28-C41-01)", async () => {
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
    write.mockImplementationOnce(
      changed({
        revision: 3,
        state: "disabled",
        releaseNumber: null,
        publishedAt: null,
        disabledAt: "2026-12-23T02:00:00Z",
      }),
    );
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

  it("keeps what was typed when somebody else changed the guide, and loads theirs on request (AC28-C43-04)", async () => {
    const view = await showOffered();
    type(view.getByLabelText("Title"), "Mine");
    write.mockReturnValueOnce(refused(409, "stale"));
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

    const press = () =>
      fireEvent.click(view.getByRole("button", { name: "Save draft" }));

    write.mockReturnValueOnce(refused(503, "unavailable"));
    press();
    await view.findByText("The change isn’t confirmed");
    write.mockReturnValueOnce(refused(400, "invalid", "Too odd."));
    press();
    await view.findByText("Too odd.");
    write.mockReturnValueOnce(refused(400, "invalid", "Still odd."));
    press();
    await view.findByText("Still odd.");
    const [first, second, third] = sent.map(({ commandId }) => commandId);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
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
