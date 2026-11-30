// @vitest-environment jsdom
import { QueryProvider } from "../../../../../../packages/database/providers/query-provider";
import { getQueryClient } from "../../../../../../packages/database/providers/query-client";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Moderation from "../../../../../../apps/admin/app/(app)/feed/content-moderation-page-client";
import { normalizesToNothing } from "../../../../../../packages/api/src/admin/workers/safety-text";

const identity = vi.hoisted(() => ({
  tenant: { id: "tenant-a" },
  user: { id: "user-a" },
  role: "admin",
  capabilities: [] as string[],
  hasCapability(capability: string) {
    return this.capabilities.includes(capability);
  },
}));
vi.mock("@asym/lib/mission-control/context", () => ({ useMC: () => identity }));
vi.mock("@asym/lib/hooks/use-locale-format", () => ({
  useLocaleFormat: () => ({ formatDateTime: () => "Formatted post date" }),
}));

const WORKER = "6f7a1c2e-0000-4000-8000-000000000001";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const WAITING = {
  id: "waiting",
  title: "Clinic opens" as string | null,
  content: "<p>Waiting update</p>",
  status: "published",
  review_state: "submitted",
  review_reason: null,
  post_type: "Update",
  visibility: "public",
  ministry_assignment_id: WORKER,
  content_version: 2,
  worker_withheld: false,
  author: { first_name: "Lee" },
};
const LIVE = {
  ...WAITING,
  id: "live",
  title: "Term two begins",
  content: "<p>Live update</p>",
  review_state: "approved",
  content_version: 5,
};
const HELD = {
  ...WAITING,
  id: "held",
  title: "Field news",
  content: "<p>Held update</p>",
  review_state: "approved",
  worker_withheld: true,
};

type Sent = { url: string; method: string; body: unknown };

type Fault =
  | "fail"
  | "lost"
  | "dropped"
  | "forbidden"
  | { wait: Promise<void>; then?: "fail" | "lost" | "dropped" | "forbidden" };

const NOTHING_CHANGED = "Something went wrong. Nothing was changed.";

const unconfirmed = (name: string) =>
  `Couldn’t confirm whether your decision on “${name}” went through. Check the update before you try again.`;

function stubServer(
  answers: {
    review?: () => Response;
    policy?: () => Response;
    policies?: () => Response;
  } = {},
) {
  const sent: Sent[] = [];
  const queue = {
    waiting: { ...WAITING },
    live: { ...LIVE },
    held: { ...HELD },
  };
  const faults: Fault[] = [];
  const nextFault = async () => {
    const fault = faults.shift();
    if (typeof fault !== "object") return fault;
    await fault.wait;
    return fault.then;
  };
  const policies = new Map([
    [
      `${WORKER}:update`,
      {
        ministry_assignment_id: WORKER,
        path: "update",
        mode: "automatic",
        reason: "Trusted writer",
      },
    ],
  ]);
  const stored = () => [queue.waiting, queue.live, queue.held];
  const refuse = (status: number, error: string) =>
    Response.json({ error }, { status });
  const decide = (url: string, body: unknown): Response | "commit" => {
    const { decision, version, reason } = (body ?? {}) as {
      decision?: string;
      version?: unknown;
      reason?: unknown;
    };
    if (
      !["approve", "reject", "withdraw"].includes(decision ?? "") ||
      (reason !== undefined &&
        (typeof reason !== "string" || reason.length > 500)) ||
      (version !== undefined &&
        (typeof version !== "number" ||
          !Number.isInteger(version) ||
          version < 1))
    )
      return refuse(400, "Invalid review");
    if (
      decision !== "approve" &&
      (reason === undefined || normalizesToNothing(reason))
    )
      return refuse(400, "Give a reason.");
    if (decision !== "withdraw" && version === undefined)
      return refuse(400, "Reload the update before you review it.");
    const post = stored().find((item) => url.includes(`/${item.id}/review`));
    if (!post) return refuse(403, "You can’t review this update.");
    if (decision === "approve" && post.review_state !== "submitted")
      return refuse(409, "Only a submitted update can be approved");
    if (decision === "reject" && post.review_state !== "submitted")
      return refuse(409, "Only a submitted update can be rejected");
    if (decision === "withdraw" && post.review_state === "withdrawn")
      return refuse(409, "The update is already withdrawn");
    if (decision !== "withdraw" && version !== post.content_version)
      return refuse(409, "The update changed since it was read");
    Object.assign(post, {
      review_state:
        decision === "approve"
          ? "approved"
          : decision === "reject"
            ? "rejected"
            : "withdrawn",
      review_reason: decision === "approve" ? null : reason,
    });
    return "commit";
  };
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      sent.push({ url, method, body });
      if (url.includes("/review")) {
        if (answers.review) return answers.review();
        const fault = await nextFault();
        if (fault === "fail") return refuse(500, NOTHING_CHANGED);
        if (fault === "forbidden")
          return refuse(403, "You can’t review this update.");
        if (fault === "dropped") throw new TypeError("Failed to fetch");
        const answer = decide(url, body);
        if (answer !== "commit") return answer;
        if (fault === "lost") throw new TypeError("Failed to fetch");
        return Response.json({ success: true });
      }
      if (answers.policy) return answers.policy();
      if (!identity.capabilities.includes("safety.restrict_publication"))
        return refuse(403, "Forbidden: requires safety.restrict_publication");
      const { ministryAssignmentId, path, mode, reason } = (body ?? {}) as {
        ministryAssignmentId?: unknown;
        path?: unknown;
        mode?: unknown;
        reason?: unknown;
      };
      if (
        typeof ministryAssignmentId !== "string" ||
        !UUID.test(ministryAssignmentId) ||
        (path !== "update" && path !== "profile") ||
        (mode !== "review" && mode !== "automatic") ||
        typeof reason !== "string" ||
        reason.length > 500
      )
        return refuse(400, "Invalid policy");
      if (normalizesToNothing(reason)) return refuse(400, "Give a reason.");
      if (
        !stored().some(
          (post) => post.ministry_assignment_id === ministryAssignmentId,
        )
      )
        return refuse(
          403,
          "You can’t change this missionary’s publication policy.",
        );
      const fault = await nextFault();
      if (fault === "fail") return refuse(500, NOTHING_CHANGED);
      if (fault === "dropped") throw new TypeError("Failed to fetch");
      policies.set(`${ministryAssignmentId}:${path}`, {
        ministry_assignment_id: ministryAssignmentId,
        path,
        mode,
        reason,
      });
      if (fault === "lost") throw new TypeError("Failed to fetch");
      return Response.json({ success: true });
    }
    if (url.includes("comments"))
      return Response.json({ comments: [], total: 0 });
    if (url.includes("publication-policies") && answers.policies)
      return answers.policies();
    if (url.includes("publication-policies"))
      return Response.json({ policies: [...policies.values()] });
    const waiting = stored().filter(
      (post) =>
        post.status === "published" && post.review_state === "submitted",
    );
    if (url.includes("reviewState=submitted"))
      return Response.json({
        posts: waiting,
        total: waiting.length,
        stats: { total: 3, flagged: 0, hidden: 0, waiting: waiting.length },
      });
    return Response.json({
      posts: stored(),
      total: 3,
      stats: { total: 3, flagged: 0, hidden: 0, waiting: waiting.length },
    });
  });
  vi.stubGlobal("fetch", fetcher);
  return { fetcher, sent, queue, faults };
}

function mount() {
  return render(
    <QueryProvider>
      <Moderation />
    </QueryProvider>,
  );
}

beforeEach(() => {
  identity.capabilities = ["updates.review"];
});
afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
});

describe("Mission Control's review queue (AL-2680, WP7 pull request 1)", () => {
  it("lists the updates waiting for review and approves one with the version it shows, then reloads the queue (fix round S4)", async () => {
    const { fetcher, sent } = stubServer();
    mount();
    expect(await screen.findByText("Waiting update")).toBeTruthy();
    expect(
      fetcher.mock.calls.some(([url]) =>
        url.includes("reviewState=submitted&status=published"),
      ),
    ).toBe(true);
    const before = fetcher.mock.calls.length;
    fireEvent.click(
      screen.getByRole("button", { name: "Approve Clinic opens" }),
    );
    await waitFor(() =>
      expect(sent).toEqual([
        {
          url: "/api/admin/posts/waiting/review",
          method: "POST",
          body: { decision: "approve", version: 2 },
        },
      ]),
    );
    await waitFor(() =>
      expect(fetcher.mock.calls.length).toBeGreaterThan(before + 1),
    );
  });

  it("checks the reason when it is sent: a blank one gets a field error, aria-invalid, its description and focus, and nothing is sent; a reason is sent (WP7 1b, item 1)", async () => {
    const { sent } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "every feed but its author’s and a reviewer’s",
    );
    const submit = within(dialog).getByRole("button", {
      name: "Don’t approve",
    }) as HTMLButtonElement;
    const reason = within(dialog).getByRole("textbox", { name: "Reason" });
    for (const blank of ["", "  ​ "]) {
      fireEvent.change(reason, { target: { value: blank } });
      expect(submit.disabled).toBe(false);
      fireEvent.click(submit);
      const error = await within(dialog).findByText("Give a reason.");
      expect(reason.getAttribute("aria-invalid")).toBe("true");
      expect(reason.getAttribute("aria-describedby")?.split(" ")).toContain(
        error.id,
      );
      expect(document.activeElement).toBe(reason);
    }
    expect(sent).toEqual([]);
    fireEvent.change(reason, {
      target: { value: "Names a partner church" },
    });
    expect(within(dialog).queryByText("Give a reason.")).toBeNull();
    expect(reason.getAttribute("aria-invalid")).toBeNull();
    fireEvent.click(submit);
    await waitFor(() =>
      expect(sent).toEqual([
        {
          url: "/api/admin/posts/waiting/review",
          method: "POST",
          body: {
            decision: "reject",
            version: 2,
            reason: "Names a partner church",
          },
        },
      ]),
    );
  });

  it("binds a rejection to the version its dialog opened on: after the list refreshes with new words the server refuses it, and the dialog says the update changed and shows the new words (WP7 1b, item 2)", async () => {
    const { sent, queue } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
    );
    const dialog = await screen.findByRole("dialog");
    queue.waiting = {
      ...queue.waiting,
      content: "<p>Waiting update, revised</p>",
      content_version: 3,
    };
    await getQueryClient().invalidateQueries({ queryKey: ["moderation"] });
    await screen.findByText("Waiting update, revised");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Names a partner church" },
    });
    const versions = () =>
      sent.map((call) => (call.body as { version?: number }).version);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Don’t approve" }),
    );
    await waitFor(() => expect(versions()).toEqual([2]));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "The update changed since it was read",
    );
    expect(
      within(dialog).getByText(
        "This update changed after you opened it. Its words now:",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Don’t approve" }),
    );
    await waitFor(() => expect(versions()).toEqual([2, 3]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  describe("a rejection is bound to one version at a time, the one its dialog shows (WP7 1b fix round, V2)", () => {
    const CHANGED = "This update changed after you opened it. Its words now:";

    async function openRejection() {
      const server = stubServer();
      mount();
      await screen.findByText("Waiting update");
      fireEvent.click(
        screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
      );
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "Reason" }),
        { target: { value: "Names a partner church" } },
      );
      const authorEdits = async (words: string, version: number) => {
        server.queue.waiting = {
          ...server.queue.waiting,
          content: `<p>${words}</p>`,
          content_version: version,
        };
        await getQueryClient().invalidateQueries({ queryKey: ["moderation"] });
        await screen.findAllByText(words);
      };
      const versions = () =>
        server.sent.map((call) => (call.body as { version?: number }).version);
      const send = async (expected: (number | undefined)[]) => {
        fireEvent.click(
          within(dialog).getByRole("button", { name: "Don’t approve" }),
        );
        await waitFor(() => expect(versions()).toEqual(expected));
        await waitFor(() =>
          expect(
            within(dialog).queryByRole("button", { name: "Cancel" }),
          ).toHaveProperty("disabled", false),
        );
      };
      const sendLast = async (expected: (number | undefined)[]) => {
        fireEvent.click(
          within(dialog).getByRole("button", { name: "Don’t approve" }),
        );
        await waitFor(() => expect(versions()).toEqual(expected));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      };
      return { ...server, dialog, authorEdits, send, sendLast };
    }

    it("moves from 2 to 3 only when 2 is refused, and stays on 3 when the update reaches 4 while it is open: the click after 4 arrives is refused and 4 is shown", async () => {
      const { dialog, authorEdits, send, sendLast } = await openRejection();
      await authorEdits("Waiting update, revised", 3);
      await send([2]);
      expect(within(dialog).getByText(CHANGED)).toBeTruthy();
      expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
      await authorEdits("Waiting update, revised again", 4);
      expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
      expect(
        within(dialog).queryByText("Waiting update, revised again"),
      ).toBeNull();
      await send([2, 3]);
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        "The update changed since it was read",
      );
      expect(
        await within(dialog).findByText("Waiting update, revised again"),
      ).toBeTruthy();
      await sendLast([2, 3, 4]);
    });

    it("keeps the version it opened on after a failure that is not a refusal as changed, even when a refresh then brings newer words: the next click sends that version and is refused", async () => {
      const { dialog, authorEdits, send, sendLast, faults } =
        await openRejection();
      faults.push("fail");
      await send([2]);
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        NOTHING_CHANGED,
      );
      await authorEdits("Waiting update, revised", 3);
      expect(within(dialog).queryByText(CHANGED)).toBeNull();
      await send([2, 2]);
      expect(await within(dialog).findByText(CHANGED)).toBeTruthy();
      expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
      await sendLast([2, 2, 3]);
    });

    it("keeps 3 after a retry at 3 fails, and sends 3 again", async () => {
      const { dialog, authorEdits, send, sendLast, faults } =
        await openRejection();
      await authorEdits("Waiting update, revised", 3);
      await send([2]);
      faults.push("fail");
      await send([2, 3]);
      expect(within(dialog).getByText(CHANGED)).toBeTruthy();
      expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
      await sendLast([2, 3, 3]);
    });

    it("scrolls inside the viewport, so long changed words leave the reason and the buttons reachable", async () => {
      const { dialog } = await openRejection();
      expect(dialog.className).toContain("overflow-y-auto");
    });
  });

  it("keeps the notice that a rejection could not be confirmed on the page when the refresh removes its update from the queue (WP7 1b fix round, V3)", async () => {
    const { faults, queue } = stubServer();
    faults.push("lost");
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Names a partner church" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Don’t approve" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(queue.waiting.review_state).toBe("rejected");
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Don’t approve Clinic opens" }),
      ).toBeNull(),
    );
    const notice = await screen.findByText(unconfirmed("Clinic opens"));
    expect(notice.closest("[role='alert']")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(
      screen.queryByText(/Couldn’t confirm whether your decision/),
    ).toBeNull();
  });

  describe("an unconfirmed decision (WP7 1c, items 19, 20, 21 and 22)", () => {
    const unconfirmedAlerts = () =>
      screen
        .queryAllByRole("alert")
        .filter((alert) =>
          alert.textContent?.includes("Couldn’t confirm whether"),
        );

    async function rejectWaiting(reason = "Names a partner church") {
      fireEvent.click(
        screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
      );
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "Reason" }),
        { target: { value: reason } },
      );
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Don’t approve" }),
      );
      return dialog;
    }

    it("is announced once, by the page's notice, while its update stays in the queue, and the list is reloaded (item 19)", async () => {
      const { fetcher, faults, sent } = stubServer();
      faults.push("dropped");
      mount();
      await screen.findByText("Waiting update");
      const before = fetcher.mock.calls.length;
      await rejectWaiting();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(await screen.findByText(unconfirmed("Clinic opens"))).toBeTruthy();
      expect(unconfirmedAlerts()).toHaveLength(1);
      expect(screen.getByText("Waiting update")).toBeTruthy();
      expect(sent).toHaveLength(1);
      await waitFor(() =>
        expect(fetcher.mock.calls.length).toBeGreaterThan(before + 1),
      );
    });

    it("ends its notice once a later decision on that update is answered (item 19)", async () => {
      const { faults } = stubServer();
      faults.push("dropped");
      mount();
      await screen.findByText("Waiting update");
      await rejectWaiting();
      expect(await screen.findByText(unconfirmed("Clinic opens"))).toBeTruthy();
      await rejectWaiting();
      await waitFor(() => expect(unconfirmedAlerts()).toHaveLength(0));
    });

    it("keeps one notice for each update whose answer was lost, naming each (item 19)", async () => {
      const { faults } = stubServer();
      faults.push("lost", "lost");
      mount();
      await screen.findByText("Waiting update");
      await rejectWaiting();
      await screen.findByText(unconfirmed("Clinic opens"));
      fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Withdraw Term two begins",
        }),
      );
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "Reason" }),
        { target: { value: "Shared a location" } },
      );
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Withdraw update" }),
      );
      expect(
        await screen.findByText(unconfirmed("Term two begins")),
      ).toBeTruthy();
      expect(screen.getByText(unconfirmed("Clinic opens"))).toBeTruthy();
      expect(unconfirmedAlerts()).toHaveLength(2);
    });

    it("calls a refusal whose words cannot be read a refusal, never unconfirmed (item 20)", async () => {
      stubServer({ review: () => new Response("not json", { status: 409 }) });
      mount();
      await screen.findByText("Waiting update");
      const dialog = await rejectWaiting();
      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        "Nothing was changed. Reload the update and try again.",
      );
      expect(unconfirmedAlerts()).toHaveLength(0);
    });

    it("says the route could not know as unconfirmed, never as the route's own words (item 22)", async () => {
      stubServer({
        review: () =>
          Response.json(
            {
              error:
                "Couldn’t confirm whether that went through. Check the update before you try again.",
              code: "UNCONFIRMED",
            },
            { status: 503 },
          ),
      });
      mount();
      await screen.findByText("Waiting update");
      await rejectWaiting();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(await screen.findByText(unconfirmed("Clinic opens"))).toBeTruthy();
      expect(unconfirmedAlerts()).toHaveLength(1);
    });

    it("gives a publication-policy change whose answer was lost a notice of its own (item 22)", async () => {
      identity.capabilities = ["updates.review", "safety.restrict_publication"];
      const { faults } = stubServer();
      faults.push("lost");
      mount();
      await screen.findByText("Waiting update");
      fireEvent.click(
        screen.getByRole("button", { name: "Publication policy for Lee" }),
      );
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "Reason" }),
        { target: { value: "New to the field" } },
      );
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Save policy" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(
        await screen.findByText(
          "Couldn’t confirm whether your change to Lee’s publication policy went through. Check the policy before you try again.",
        ),
      ).toBeTruthy();
      expect(unconfirmedAlerts()).toHaveLength(1);
    });

    it("titles the rejection dialog from the same read as its words and version (item 21)", async () => {
      const { queue } = stubServer();
      mount();
      await screen.findByText("Waiting update");
      fireEvent.click(
        screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
      );
      const dialog = await screen.findByRole("dialog");
      queue.waiting = {
        ...queue.waiting,
        title: "Clinic reopened",
        content: "<p>Waiting update, revised</p>",
        content_version: 3,
      };
      await getQueryClient().invalidateQueries({ queryKey: ["moderation"] });
      await screen.findByText("Waiting update, revised");
      expect(
        within(dialog).getByRole("heading", {
          name: "Don’t approve “Clinic opens”",
        }),
      ).toBeTruthy();
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "Reason" }),
        { target: { value: "Names a partner church" } },
      );
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Don’t approve" }),
      );
      expect(
        await within(dialog).findByRole("heading", {
          name: "Don’t approve “Clinic reopened”",
        }),
      ).toBeTruthy();
      expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
    });

    it.each([
      ["fail", NOTHING_CHANGED],
      ["forbidden", "You can’t review this update."],
    ] as const)(
      "keeps the notice when a later decision on that update is answered %s, which says nothing about the earlier one (fix round F2)",
      async (fault, words) => {
        const { faults } = stubServer();
        faults.push("dropped", fault);
        mount();
        await screen.findByText("Waiting update");
        await rejectWaiting();
        expect(
          await screen.findByText(unconfirmed("Clinic opens")),
        ).toBeTruthy();
        const dialog = await rejectWaiting();
        expect((await within(dialog).findByRole("alert")).textContent).toBe(
          words,
        );
        fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(unconfirmedAlerts()).toHaveLength(1);
      },
    );

    it.each([502, 503, 504])(
      "calls a %i the route cannot have written unconfirmed, whatever its body says (fix round F2)",
      async (status) => {
        stubServer({
          review: () => Response.json({ error: "Bad gateway" }, { status }),
        });
        mount();
        await screen.findByText("Waiting update");
        await rejectWaiting();
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(
          await screen.findByText(unconfirmed("Clinic opens")),
        ).toBeTruthy();
      },
    );

    it("announces a lost answer again when the same decision is lost again, still with one notice (fix round F3)", async () => {
      const { faults } = stubServer();
      faults.push("dropped", "dropped");
      mount();
      await screen.findByText("Waiting update");
      await rejectWaiting();
      const first = await screen.findByText(unconfirmed("Clinic opens"));
      await rejectWaiting();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() =>
        expect(screen.getByText(unconfirmed("Clinic opens"))).not.toBe(first),
      );
      expect(unconfirmedAlerts()).toHaveLength(1);
    });

    it("names a changed update in the rejection dialog as its card does, never by the title it had (fix round F4)", async () => {
      const { queue } = stubServer();
      mount();
      await screen.findByText("Waiting update");
      fireEvent.click(
        screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
      );
      const dialog = await screen.findByRole("dialog");
      queue.waiting = {
        ...queue.waiting,
        title: null,
        content: "<p>Waiting update, revised</p>",
        content_version: 3,
      };
      await getQueryClient().invalidateQueries({ queryKey: ["moderation"] });
      await screen.findByText("Waiting update, revised");
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "Reason" }),
        { target: { value: "Names a partner church" } },
      );
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Don’t approve" }),
      );
      expect(
        await within(dialog).findByRole("heading", {
          name: "Don’t approve “Lee”",
        }),
      ).toBeTruthy();
    });

    it("announces an earlier lost approval after the later rejection was refused", async () => {
      const gate = Promise.withResolvers<void>();
      const { faults } = stubServer();
      faults.push({ wait: gate.promise, then: "dropped" }, "fail");
      mount();
      await screen.findByText("Waiting update");
      fireEvent.click(
        screen.getByRole("button", { name: "Approve Clinic opens" }),
      );
      const dialog = await rejectWaiting();
      await within(dialog).findByText(NOTHING_CHANGED);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      gate.resolve();
      expect(await screen.findByText(unconfirmed("Clinic opens"))).toBeTruthy();
    });

    it("announces an earlier lost policy change after a later change was refused", async () => {
      identity.capabilities.push("safety.restrict_publication");
      const gate = Promise.withResolvers<void>();
      const { faults, queue, sent } = stubServer();
      faults.push({ wait: gate.promise, then: "dropped" }, "fail");
      const save = async () => {
        fireEvent.click(
          await screen.findByRole("button", {
            name: "Publication policy for Lee",
          }),
        );
        const dialog = await screen.findByRole("dialog");
        fireEvent.change(
          within(dialog).getByRole("textbox", { name: "Reason" }),
          { target: { value: "Field review" } },
        );
        fireEvent.click(
          within(dialog).getByRole("button", { name: "Save policy" }),
        );
        return dialog;
      };
      mount();
      await save();
      await waitFor(() => expect(sent).toHaveLength(1));
      queue.waiting.id = "another-update";
      await getQueryClient().invalidateQueries({ queryKey: ["moderation"] });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const dialog = await save();
      await within(dialog).findByText(NOTHING_CHANGED);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      gate.resolve();
      expect(
        await screen.findByText(/Couldn’t confirm whether your change to Lee/),
      ).toBeTruthy();
    });

    it("lets only the latest decision sent on an update speak for it: an earlier approval lost after a later rejection was answered says nothing (fix round F5)", async () => {
      const gate = Promise.withResolvers<void>();
      const { faults, fetcher } = stubServer();
      faults.push({ wait: gate.promise, then: "dropped" });
      mount();
      await screen.findByText("Waiting update");
      fireEvent.click(
        screen.getByRole("button", { name: "Approve Clinic opens" }),
      );
      await rejectWaiting();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const before = fetcher.mock.calls.length;
      gate.resolve();
      await waitFor(() =>
        expect(fetcher.mock.calls.length).toBeGreaterThan(before),
      );
      expect(unconfirmedAlerts()).toHaveLength(0);
    });

    it("lets only the latest decision sent on an update speak for it: an earlier approval that succeeds after a later rejection was lost leaves the notice (fix round F5)", async () => {
      const gate = Promise.withResolvers<void>();
      const { faults, fetcher } = stubServer();
      faults.push({ wait: gate.promise }, "dropped");
      mount();
      await screen.findByText("Waiting update");
      fireEvent.click(
        screen.getByRole("button", { name: "Approve Clinic opens" }),
      );
      await rejectWaiting();
      expect(await screen.findByText(unconfirmed("Clinic opens"))).toBeTruthy();
      const before = fetcher.mock.calls.length;
      gate.resolve();
      await waitFor(() =>
        expect(fetcher.mock.calls.length).toBeGreaterThan(before),
      );
      expect(unconfirmedAlerts()).toHaveLength(1);
    });
  });

  it("withdraws an approved update from All posts with a reason, and offers no withdrawal on one still waiting there", async () => {
    const { sent } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
    await screen.findByText("Live update");
    expect(
      screen.queryByRole("button", { name: "Withdraw Clinic opens" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Withdraw Term two begins" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Shared a location" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Withdraw update" }),
    );
    await waitFor(() =>
      expect(sent).toEqual([
        {
          url: "/api/admin/posts/live/review",
          method: "POST",
          body: { decision: "withdraw", reason: "Shared a location" },
        },
      ]),
    );
  });

  it("checks the reason of a withdrawal and of a publication policy the same way when it is sent (WP7 1b, item 1)", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    const { sent } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
    await screen.findByText("Live update");
    for (const [open, send] of [
      ["Withdraw Term two begins", "Withdraw update"],
      ["Publication policy for Lee", "Save policy"],
    ] as const) {
      fireEvent.click(screen.getAllByRole("button", { name: open })[0]!);
      const dialog = await screen.findByRole("dialog");
      const reason = within(dialog).getByRole("textbox", { name: "Reason" });
      fireEvent.click(within(dialog).getByRole("button", { name: send }));
      const error = await within(dialog).findByText("Give a reason.");
      expect(reason.getAttribute("aria-invalid")).toBe("true");
      expect(reason.getAttribute("aria-describedby")?.split(" ")).toContain(
        error.id,
      );
      expect(document.activeElement).toBe(reason);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    expect(sent).toEqual([]);
  });

  it("shows the server's refusal beside the update, keeps it in the queue and reloads the queue, since the refusal means it changed (fix round A3)", async () => {
    const { fetcher } = stubServer({
      review: () =>
        Response.json(
          { error: "The update changed since it was read" },
          { status: 409 },
        ),
    });
    mount();
    await screen.findByText("Waiting update");
    const before = fetcher.mock.calls.length;
    fireEvent.click(
      screen.getByRole("button", { name: "Approve Clinic opens" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The update changed since it was read",
    );
    expect(screen.getByText("Waiting update")).toBeTruthy();
    await waitFor(() =>
      expect(fetcher.mock.calls.length).toBeGreaterThan(before + 1),
    );
  });

  it("marks a withheld update in All posts and says who still sees it (fix round C5)", async () => {
    stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
    await screen.findByText("Held update");
    expect(screen.getAllByText("Withheld")).toHaveLength(1);
    expect(
      screen.getByText(
        "Withheld while its worker is restricted: off every feed but its author’s and a reviewer’s.",
      ),
    ).toBeTruthy();
  });
});

describe("the publication policy of a missionary path (AL-2680, WP7 pull request 1)", () => {
  it("shows each update's policy, and lets staff who may restrict publication set it with a reason", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    const { sent } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    expect(
      screen.getByText("Lee’s updates publish without review"),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Publication policy for Lee" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Review each update first" }),
    );
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "New to the field" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save policy" }),
    );
    await waitFor(() =>
      expect(sent).toEqual([
        {
          url: "/api/admin/publication-policies",
          method: "PUT",
          body: {
            ministryAssignmentId: WORKER,
            path: "update",
            mode: "review",
            reason: "New to the field",
          },
        },
      ]),
    );
  });

  it("shows no policy and offers no control while the policies are unknown, and says so when they fail to load (fix round A2)", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    stubServer({
      policies: () => Response.json({ error: "unavailable" }, { status: 500 }),
    });
    mount();
    await screen.findByText("Waiting update");
    expect(
      (await screen.findAllByText("Publication policy unavailable")).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByText(/updates (wait for review|publish without review)/),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Publication policy for/ }),
    ).toBeNull();
  });

  it("opens the policy dialog on the stored mode every time, not on a choice left unsaved (fix round A2)", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    stubServer();
    mount();
    await screen.findByText("Waiting update");
    const open = async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Publication policy for Lee" }),
      );
      return screen.findByRole("dialog");
    };
    let dialog = await open();
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Review each update first" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    dialog = await open();
    expect(
      within(dialog)
        .getByRole("radio", { name: "Publish without review" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("shows the mode the server stored once a policy is saved, from a stand-in that refuses what the route refuses and stores what it accepts (fix round F6)", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    stubServer();
    mount();
    await screen.findByText("Waiting update");
    expect(
      screen.getByText("Lee’s updates publish without review"),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Publication policy for Lee" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Review each update first" }),
    );
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "New to the field" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save policy" }),
    );
    expect(
      await screen.findByText("Lee’s updates wait for review"),
    ).toBeTruthy();
  });

  it("offers no policy control to staff without that permission", async () => {
    stubServer();
    mount();
    await screen.findByText("Waiting update");
    expect(
      screen.queryByRole("button", { name: /Publication policy for/ }),
    ).toBeNull();
  });
});
