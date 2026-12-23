// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  abortable,
  asked,
  elapse,
  ended,
  live,
  openPage,
  reloadDocument,
  SCOPE_A,
  SCOPE_B,
  sent,
  server,
  show,
  startBrowser,
  stopBrowser,
  TENANT_A,
  turnPage,
  unavailable,
  wake,
} from "./assignment-watch-fixture";

beforeEach(() => startBrowser());

afterEach(() => {
  cleanup();
  stopBrowser();
});

const note = () => screen.queryByText("private care note");
const root = () => document.documentElement.style.display;

function expectRetired() {
  expect(note()).toBeNull();
  expect(screen.getByRole("status").textContent).toBe(
    "Loading this page again…",
  );
  expect(reloadDocument).toHaveBeenCalledOnce();
}

describe("the assignment watch (AL-2671, FR-108)", () => {
  it("asks as the page opens and every 2.5 seconds while it is visible, for the document's own assignment, and never renews the idle session", async () => {
    await openPage();
    expect(asked()).toHaveLength(1);

    await elapse(2499);
    expect(asked()).toHaveLength(1);
    await elapse(1);
    expect(asked()).toHaveLength(2);
    await elapse(2500);
    expect(asked()).toHaveLength(3);

    for (const { method, headers } of asked()) {
      expect(method).toBe("GET");
      expect(headers.get("x-asym-tenant")).toBe(SCOPE_A.tenantId);
      expect(headers.get("x-asym-assignment")).toBe(SCOPE_A.assignmentId);
      expect(headers.has("x-asym-activity")).toBe(false);
    }

    expect(sent).toHaveLength(3);
    expect(note()).not.toBeNull();
  });

  it("keeps the 2.5 seconds between questions when the answers are slow", async () => {
    server.assignment = () =>
      new Promise((resolve) => {
        setTimeout(() => resolve(live()), 1000);
      });
    await openPage();

    await elapse(2499);
    expect(asked()).toHaveLength(1);
    await elapse(1);
    expect(asked()).toHaveLength(2);
  });

  it("goes on asking when every answer takes longer than a read may take unconfirmed", async () => {
    server.assignment = () =>
      new Promise((resolve) => {
        setTimeout(() => resolve(live()), 3000);
      });
    await openPage();

    await elapse(3500);
    expect(asked()).toHaveLength(2);
    await elapse(3500);
    expect(asked()).toHaveLength(3);

    server.assignment = ended;
    await elapse(3500);
    expect(asked()).toHaveLength(4);
    expectRetired();
  });

  it("is silent while the page is hidden, drops the question in flight, and asks at once when the page is visible again", async () => {
    server.assignment = (request) =>
      abortable(request, new Promise<Response>(() => {}));
    await openPage();
    await elapse(600);

    await show("hidden");
    expect(asked()[0]?.signal?.aborted).toBe(true);
    await elapse(60_000);
    await wake("focus", "online");
    expect(asked()).toHaveLength(1);

    server.assignment = ended;
    await show("visible");
    expect(asked()).toHaveLength(2);
    expectRetired();
  });

  it.each(["focus", "pageshow", "online"])(
    "asks at once on %s",
    async (type) => {
      await openPage();
      await elapse(1000);
      expect(asked()).toHaveLength(1);

      server.assignment = ended;
      await wake(type);

      expect(asked()).toHaveLength(2);
      expectRetired();
    },
  );

  it("asks again, and drops the question that hangs, when the connection returns", async () => {
    server.assignment = (request) =>
      abortable(request, new Promise<Response>(() => {}));
    await openPage();
    await elapse(1000);

    server.assignment = ended;
    await wake("online");

    expect(asked()).toHaveLength(2);
    expect(asked()[0]?.signal?.aborted).toBe(true);
    expectRetired();
  });

  it("asks once for events that come together, and never twice within 500 milliseconds", async () => {
    await openPage();
    await elapse(1000);

    await wake("focus", "pageshow", "online");
    expect(asked()).toHaveLength(2);

    await elapse(100);
    await wake("focus", "online");
    expect(asked()).toHaveLength(2);
    await elapse(399);
    expect(asked()).toHaveLength(2);
    await elapse(1);
    expect(asked()).toHaveLength(3);
  });

  it("waits 2, 4, 8, 16 and then 30 seconds after failures, keeps the page, and returns to 2.5 seconds on an answer", async () => {
    const failures = [
      unavailable,
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => Response.json({ state: "something else" }),
      () =>
        Response.json(
          { code: "SESSION_EXPIRED", error: "Sign in again." },
          { status: 401 },
        ),
      unavailable,
      unavailable,
    ];

    server.assignment = () => (failures.shift() ?? live)();
    await openPage();

    let count = 1;

    for (const wait of [2000, 4000, 8000, 16_000, 30_000, 30_000, 2500]) {
      await elapse(wait - 1);
      expect(asked()).toHaveLength(count);
      await elapse(1);
      count += 1;
      expect(asked()).toHaveLength(count);
    }

    expect(note()).not.toBeNull();
    expect(reloadDocument).not.toHaveBeenCalled();
  });

  it("gives up on a question the server never answers", async () => {
    const deadline = new AbortController();

    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(deadline.signal);

    server.assignment = (request) =>
      abortable(request, new Promise<Response>(() => {}));
    await openPage();
    expect(timeout).toHaveBeenCalledWith(10_000);

    server.assignment = () => live();
    deadline.abort();
    await elapse(1999);
    expect(asked()).toHaveLength(1);
    await elapse(1);
    expect(asked()).toHaveLength(2);
    expect(note()).not.toBeNull();
  });

  it("retires the page when the assignment ended, within one question", async () => {
    await openPage();
    server.assignment = ended;

    await elapse(2500);

    expect(asked()).toHaveLength(2);
    expectRetired();
    await elapse(60_000);
    expect(asked()).toHaveLength(2);
  });

  it("retires a page rendered for a tenant administrator who no longer is one", async () => {
    server.assignment = () => live(true);
    await openPage({ ...SCOPE_A, isTenantAdmin: true });
    await elapse(2500);
    expect(note()).not.toBeNull();

    server.assignment = () => live(false);
    await elapse(2500);

    expectRetired();
  });

  it("leaves the page alone when its person becomes a tenant administrator, and retires it when that ends again", async () => {
    await openPage();
    server.assignment = () => live(true);
    await elapse(5000);
    expect(note()).not.toBeNull();
    expect(reloadDocument).not.toHaveBeenCalled();

    server.assignment = () => live(false);
    await elapse(2500);

    expectRetired();
  });

  it("retires only the page of the organization where the role ended", async () => {
    server.assignment = () => live();
    await openPage(SCOPE_A, "note of the first organization");
    await openPage(SCOPE_B, "note of the second organization");

    server.assignment = ({ headers }) =>
      headers.get("x-asym-tenant") === TENANT_A ? ended() : live();
    await elapse(5000);

    expect(screen.queryByText("note of the first organization")).toBeNull();
    expect(
      screen.queryByText("note of the second organization"),
    ).not.toBeNull();
    expect(reloadDocument).toHaveBeenCalledOnce();
  });
});

describe("a page the browser keeps for Back (AL-2671, FR-108)", () => {
  it("is hidden as it is kept, and shown again only after a live answer asked for on its return", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    vi.spyOn(window, "scrollX", "get").mockReturnValue(3);
    vi.spyOn(window, "scrollY", "get").mockReturnValue(640);
    await openPage();
    await elapse(1000);

    await turnPage("pagehide", true);
    expect(root()).toBe("none");

    const answers: ((response: Response) => void)[] = [];
    server.assignment = () =>
      new Promise((resolve) => {
        answers.push(resolve);
      });
    await turnPage("pageshow", true);
    expect(asked()).toHaveLength(2);
    await elapse(500);
    expect(root()).toBe("none");
    expect(scrollTo).not.toHaveBeenCalled();

    const [answer] = answers;
    assert.isDefined(answer);
    answer(live());
    await elapse(0);

    expect(root()).toBe("");
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({
      left: 3,
      top: 640,
      behavior: "instant",
    });
    expect(note()).not.toBeNull();
    await elapse(3000);
    expect(reloadDocument).not.toHaveBeenCalled();
  });

  it("shows the reload notice and never the page when the role ended meanwhile", async () => {
    await openPage();
    await elapse(1000);
    await turnPage("pagehide", true);

    const seen: (string | null)[] = [];
    server.assignment = () => {
      seen.push(root());

      return ended();
    };

    await turnPage("pageshow", true);

    expect(seen).toEqual(["none"]);
    expectRetired();
    expect(root()).toBe("");
  });

  it.each([
    ["no answer comes", () => new Promise<Response>(() => {})],
    ["the server cannot say", unavailable],
  ])(
    "loads the page again when %s within 3 seconds",
    async (_label, answer) => {
      await openPage();
      await elapse(1000);
      await turnPage("pagehide", true);
      server.assignment = answer;
      await turnPage("pageshow", true);

      await elapse(2999);
      expect(reloadDocument).not.toHaveBeenCalled();
      expect(root()).toBe("none");
      await elapse(1);

      expect(reloadDocument).toHaveBeenCalledOnce();
      expect(root()).toBe("none");
    },
  );

  it("offers a way out, and never an empty page, when the browser may not load it again", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Refused", "QuotaExceededError");
    });
    await openPage();
    await elapse(1000);
    await turnPage("pagehide", true);
    server.assignment = unavailable;
    await turnPage("pageshow", true);

    await elapse(3000);

    expect(reloadDocument).not.toHaveBeenCalled();
    expect(note()).toBeNull();
    expect(root()).toBe("");
    expect(screen.getByRole("status").textContent).toBe(
      "This page could not load again.",
    );
    expect(screen.getByRole("button", { name: "Reload" })).not.toBeNull();
  });

  it("does not hide a page that is not kept", async () => {
    await openPage();
    await turnPage("pagehide", false);
    expect(root()).toBe("");
  });

  it("does not take an answer to a question asked before the page was kept", async () => {
    const answers: ((response: Response) => void)[] = [];
    server.assignment = () =>
      new Promise((resolve) => {
        answers.push(resolve);
      });
    await openPage();
    await elapse(600);
    await turnPage("pagehide", true);
    await turnPage("pageshow", true);
    expect(answers).toHaveLength(2);

    answers[0]?.(live());
    await elapse(0);
    expect(root()).toBe("none");

    answers[1]?.(live());
    await elapse(0);
    expect(root()).toBe("");
  });
});
