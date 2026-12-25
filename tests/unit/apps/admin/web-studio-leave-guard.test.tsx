// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { FragmentHistory } from "@asym/ui/components/fragment-history";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  failed,
  field,
  held,
  LEAVE_LINK,
  openStudioEditor,
  OPENED,
  pass,
  router,
  saved,
  type,
} from "./web-studio-payload-editor";

const { setImmediate } = globalThis;

const navigation = Object.assign(new EventTarget(), {
  currentEntry: null,
  entries: () => [],
});

vi.stubGlobal("navigation", navigation);

let network: ReturnType<typeof connectStudio>;

const realTurn = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

const invalid = failed(400, {
  errors: [
    {
      name: "ValidationError",
      message: "The following field is invalid: Title",
      data: { errors: [{ message: "Too long.", path: "title" }] },
    },
  ],
});

const stale = failed(409, {
  errors: [
    {
      message: "Stale",
      data: {
        code: "stale_document",
        collection: "pages",
        id: DOC,
        loadedAt: OPENED,
        savedAt: "2026-12-01T08:03:00.000Z",
      },
    },
  ],
});

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  router.push.mockClear();
  network = connectStudio();
});

afterEach(closeStudio);

const leaveButtons = () =>
  screen.queryAllByRole("button", { name: "Leave anyway", hidden: true });

async function followLink() {
  const link = screen.getByText("Another page");
  link.focus();
  const wentOn = fireEvent.click(link);
  await pass(300);

  return wentOn;
}

async function leaveAnyway() {
  const [button] = leaveButtons();

  if (!button) {
    throw new Error("Nothing asked");
  }

  fireEvent.click(button);
  await pass(300);
}

const pushed = () => router.push.mock.calls.map(([href]) => String(href));

describe("FR-88: leaving a page with unsaved text", () => {
  it("never asks when nothing is unsaved: on opening, and after a save", async () => {
    await openStudioEditor();
    expect(asksBeforeUnload()).toBe(false);

    type("title", "One");
    await pass(3000);
    expect(network.saves).toHaveLength(1);
    expect(asksBeforeUnload()).toBe(false);
    await followLink();
    expect(leaveButtons()).toHaveLength(0);
  });

  it("asks once while valid text waits to be saved, and goes on when the person says so", async () => {
    await openStudioEditor();
    type("title", "One");
    await pass(100);

    expect(asksBeforeUnload()).toBe(true);
    await expect(followLink()).resolves.toBe(false);
    expect(leaveButtons()).toHaveLength(1);
    expect(pushed()).toEqual([]);

    await leaveAnyway();
    expect(pushed()).toEqual([`${window.location.origin}${LEAVE_LINK}`]);
    expect(leaveButtons()).toHaveLength(0);
  });

  it("asks exactly once while the form is invalid and Payload mounts its own guard", async () => {
    await openStudioEditor();
    network.answers.push(invalid);
    type("title", "One");
    await pass(3000);

    expect(asksBeforeUnload()).toBe(true);
    await followLink();
    expect(leaveButtons()).toHaveLength(1);
    await leaveAnyway();
    expect(pushed()).toEqual([`${window.location.origin}${LEAVE_LINK}`]);
  });

  it("asks on a new page that was never saved", async () => {
    await openStudioEditor({ isNew: true });
    type("title", "One");
    await pass(5000);

    expect(network.saves).toHaveLength(0);
    expect(asksBeforeUnload()).toBe(true);
    await followLink();
    expect(leaveButtons()).toHaveLength(1);
  });

  it("keeps the question working while a retry runs under it", async () => {
    await openStudioEditor();
    network.otherwise = disconnected;
    type("title", "One");
    await pass(3000);
    await followLink();
    expect(leaveButtons()).toHaveLength(1);

    const before = network.saves.length;
    await pass(16_000);
    expect(network.saves.length).toBeGreaterThan(before);
    expect(leaveButtons()).toHaveLength(1);

    await leaveAnyway();
    expect(pushed()).toEqual([`${window.location.origin}${LEAVE_LINK}`]);
  });

  it("asks at every moment of a failing save, in flight or between tries", async () => {
    await openStudioEditor();
    network.otherwise = async (save) => {
      await new Promise((resolve) => {
        setTimeout(resolve, 3000);
      });

      return await failed(503)(save);
    };

    type("title", "One");

    for (let second = 0; second < 40; second += 1) {
      await pass(1000);
      expect(asksBeforeUnload()).toBe(true);
    }

    expect(network.saves.length).toBeGreaterThan(2);
  });

  it("stays on the page, with the text, when the person chooses to stay", async () => {
    await openStudioEditor();
    type("title", "One");
    await pass(100);
    await followLink();
    fireEvent.click(
      screen.getByRole("button", { name: "Stay on this page", hidden: true }),
    );
    await pass(300);

    expect(leaveButtons()).toHaveLength(0);
    expect(pushed()).toEqual([]);
    expect(field("title").value).toBe("One");
  });

  it.each([
    ["a new tab", { ctrlKey: true }],
    ["the menu of another button", { button: 1 }],
  ])("does not ask for a click that opens %s", async (_name, init) => {
    await openStudioEditor();
    type("title", "One");
    await pass(100);
    fireEvent.click(screen.getByText("Another page"), init);
    await pass(300);

    expect(leaveButtons()).toHaveLength(0);
  });

  it.each([
    ["a place on this page", { href: "#summary" }],
    [
      "an address that opens in a new tab",
      { href: LEAVE_LINK, target: "_blank" },
    ],
    ["a download", { download: "", href: LEAVE_LINK }],
  ])("does not ask for a link to %s", async (_name, attributes) => {
    await openStudioEditor();
    type("title", "One");
    await pass(100);
    const link = document.createElement("a");

    for (const [name, value] of Object.entries(attributes)) {
      link.setAttribute(name, value);
    }

    link.addEventListener("click", (event) => event.preventDefault());
    document.body.append(link);
    fireEvent.click(link);
    await pass(300);
    link.remove();

    expect(leaveButtons()).toHaveLength(0);
    expect(asksBeforeUnload()).toBe(true);
  });

  it("leaves a collection without drafts to Payload's one guard", async () => {
    await openStudioEditor({ collection: "navigation" });
    type("label", "Main menu");
    await pass(100);

    expect(asksBeforeUnload()).toBe(true);
    await followLink();
    expect(leaveButtons()).toHaveLength(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

test("raises no prompt for the one reload the stale notice begins, and asks again after it, because Reload is itself the choice to leave", async () => {
  await openStudioEditor();
  network.answers.push(stale);
  type("title", "One");
  await pass(3000);
  expect(asksBeforeUnload()).toBe(true);

  const prompts: boolean[] = [];
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    prompts.push(asksBeforeUnload(), asksBeforeUnload());
  });

  expect(prompts).toEqual([false, true]);
});

test("keeps the answer of a good save out of the question", async () => {
  await openStudioEditor();
  network.answers.push(failed(503), saved);
  type("title", "One");
  await pass(3000);
  expect(asksBeforeUnload()).toBe(true);
  await pass(5100);
  expect(asksBeforeUnload()).toBe(false);
});

describe("FR-179: Back and Forward ask the same question", () => {
  const navigate = ({
    sameDocument = false,
    url = window.location.href,
    userInitiated = false,
  } = {}) => {
    navigation.dispatchEvent(
      Object.assign(new Event("navigate"), {
        destination: { sameDocument, url },
        userInitiated,
      }),
    );
  };

  const typeMore = (kind: "beforeinput" | "input") => {
    field("title").dispatchEvent(new Event(kind, { bubbles: true }));
  };

  const PAGE = `/web-studio/collections/pages/${DOC}`;
  const LIST = "/web-studio/collections/pages";
  const heardByTheRouter: string[] = [];

  const hear = () => {
    heardByTheRouter.push(window.location.pathname);
  };

  beforeEach(() => {
    heardByTheRouter.length = 0;
    window.addEventListener("popstate", hear);
  });

  afterEach(() => window.removeEventListener("popstate", hear));

  async function traverse(steps: number, settle = () => pass(300)) {
    window.history.go(steps);

    for (let turn = 0; turn < 8; turn += 1) {
      await act(async () => {
        await realTurn();
      });
    }

    await settle();
  }

  async function openBetweenTwoPages(
    options?: Parameters<typeof openStudioEditor>[0],
  ) {
    await openStudioEditor(options);
    const here = window.location.pathname;
    window.history.replaceState({}, "", LIST);
    window.history.pushState({}, "", here);
    window.history.pushState({}, "", LEAVE_LINK);
    await traverse(-1);
    heardByTheRouter.length = 0;
  }

  async function answer(name: "Leave anyway" | "Stay on this page") {
    fireEvent.click(screen.getByRole("button", { name, hidden: true }));
    await traverse(0);
  }

  it.each([
    ["Back", -1, LIST],
    ["Forward", 1, LEAVE_LINK],
  ])(
    "asks once before %s leaves unsaved text, and goes there only when told to",
    async (_name, steps, elsewhere) => {
      await openBetweenTwoPages();
      type("title", "One");
      await pass(100);

      await traverse(steps);
      expect(leaveButtons()).toHaveLength(1);
      expect(window.location.pathname).toBe(PAGE);

      await answer("Stay on this page");
      expect(leaveButtons()).toHaveLength(0);
      expect(window.location.pathname).toBe(PAGE);
      expect(field("title").value).toBe("One");
      expect(heardByTheRouter).toEqual([]);

      await pass(3000);
      network.answers.push(disconnected);
      type("title", "Two");
      await pass(100);
      await traverse(steps);
      expect(leaveButtons()).toHaveLength(1);
      await answer("Leave anyway");

      expect(leaveButtons()).toHaveLength(0);
      expect(window.location.pathname).toBe(elsewhere);
      expect(heardByTheRouter).toEqual([elsewhere]);
    },
  );

  async function agreeToBack() {
    await openBetweenTwoPages();
    type("title", "One");
    await pass(100);
    await traverse(-1);
    fireEvent.click(
      screen.getByRole("button", { name: "Leave anyway", hidden: true }),
    );
    expect(asksBeforeUnload()).toBe(true);
    await traverse(0);
    expect(window.location.pathname).toBe(LIST);
  }

  it.each([
    ["of the agreed page", {}],
    [
      "of the agreed page, which Safari counts as the person's just after a click",
      { userInitiated: true },
    ],
    [
      "that the server sends on to another address",
      { url: "https://example.org/elsewhere" },
    ],
  ])(
    "lets the load Next begins after an agreed Back, %s, go without the browser's own question, once",
    async (_name, load) => {
      await agreeToBack();
      navigate(load);
      await pass(500);
      expect(asksBeforeUnload()).toBe(false);
      expect(asksBeforeUnload()).toBe(true);
    },
  );

  it.each<[string, () => void | Promise<void>]>([
    ["closes the tab or loads it again", () => undefined],
    [
      "opens a link to another address",
      () => navigate({ url: "https://example.org/other", userInitiated: true }),
    ],
    [
      "is still there a second after Next's load began",
      async () => {
        navigate();
        await pass(1000);
      },
    ],
    [
      "stays while Next writes the address",
      () => navigate({ sameDocument: true }),
    ],
    [
      "types more before Next loads the page",
      () => {
        typeMore("input");
        navigate();
      },
    ],
    [
      "edits rich text before Next loads the page",
      () => {
        typeMore("beforeinput");
        navigate();
      },
    ],
  ])(
    "keeps the browser's own question after an agreed Back when the person %s",
    async (_name, then) => {
      await agreeToBack();
      await then();
      expect(asksBeforeUnload()).toBe(true);
    },
  );

  it("keeps the browser's own question when an agreed Back only changes the page's own address", async () => {
    await openStudioEditor();
    network.otherwise = failed(503);
    window.history.pushState({}, "", `${PAGE}?locale=en`);
    type("title", "One");
    await pass(100);
    await traverse(-1);
    expect(leaveButtons()).toHaveLength(1);
    expect(window.location.search).toBe("?locale=en");

    await answer("Leave anyway");
    expect(window.location.pathname + window.location.search).toBe(PAGE);
    expect(field("title").value).toBe("One");
    expect(asksBeforeUnload()).toBe(true);

    type("title", "Two");
    await pass(100);
    expect(asksBeforeUnload()).toBe(true);
  });

  it("keeps the browser's own question for newer text when everything was stored before the answer", async () => {
    await openBetweenTwoPages();
    type("title", "One");
    await pass(100);
    await traverse(-1);
    await pass(3000);
    expect(network.saves).toHaveLength(1);
    expect(asksBeforeUnload()).toBe(false);

    await answer("Leave anyway");
    type("title", "Two");
    await pass(100);
    expect(asksBeforeUnload()).toBe(true);
  });

  it.each([
    ["Back", -1],
    ["Forward", 1],
  ])(
    "neither moves nor lets text go for an answer about %s that a new page overtook",
    async (_name, steps) => {
      await openBetweenTwoPages();
      network.otherwise = failed(503);
      type("title", "One");
      await pass(100);
      await traverse(steps);
      expect(leaveButtons()).toHaveLength(1);

      window.history.pushState({}, "", "/web-studio/collections/pages/new");
      await answer("Leave anyway");
      expect(window.location.pathname).toBe(
        "/web-studio/collections/pages/new",
      );
      expect(asksBeforeUnload()).toBe(true);

      await traverse(-1);
      expect(leaveButtons()).toHaveLength(1);
      expect(window.location.pathname).toBe(
        "/web-studio/collections/pages/new",
      );
      expect(heardByTheRouter).toEqual([]);
    },
  );

  it("does not ask on Back when the page is stored", async () => {
    await openBetweenTwoPages();
    type("title", "One");
    await pass(3000);
    expect(network.saves).toHaveLength(1);

    await traverse(-1);
    expect(leaveButtons()).toHaveLength(0);
    expect(heardByTheRouter).toEqual([LIST]);
  });

  it.each([
    ["is still on its way", () => held().answer],
    ["failed", () => failed(503)],
    ["was refused", () => stale],
  ])("asks on Back while the last save %s", async (_name, lastSave) => {
    await openBetweenTwoPages();
    network.answers.push(lastSave());
    type("title", "One");
    await pass(3000);
    expect(network.saves).toHaveLength(1);

    await traverse(-1);
    expect(leaveButtons()).toHaveLength(1);
    expect(heardByTheRouter).toEqual([]);
  });

  it("does not ask on Back between places of the same page, and asks once when Back leaves it", async () => {
    await openBetweenTwoPages();
    render(<FragmentHistory />);
    History.prototype.pushState.call(window.history, null, "", "#content");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    type("title", "One");
    await pass(100);

    await traverse(-1);
    expect(leaveButtons()).toHaveLength(0);
    expect(window.location.hash).toBe("");
    expect(field("title").value).toBe("One");

    await traverse(-1);
    expect(leaveButtons()).toHaveLength(1);
  });

  it.each([
    ["a menu", { collection: "navigation" }, "label"],
    ["a page that was never saved", { isNew: true }, "title"],
  ] as const)(
    "asks once on Back from %s with unsaved text",
    async (_name, options, name) => {
      await openBetweenTwoPages(options);
      await traverse(1);
      await traverse(-1);
      expect(leaveButtons()).toHaveLength(0);

      type(name, "One");
      await pass(100);
      await traverse(-1);
      expect(leaveButtons()).toHaveLength(1);

      await answer("Leave anyway");
      navigate();
      expect(asksBeforeUnload()).toBe(false);
      expect(heardByTheRouter.at(-1)).toBe(LIST);
    },
  );

  it.each([
    ["a menu", "navigation", "label"],
    ["an image", "media", "alt"],
  ] as const)(
    "leaves one question open when Back follows a link on %s, and it answers for Back",
    async (_name, collection, name) => {
      await openBetweenTwoPages({ collection });
      type(name, "One");
      await pass(100);

      await followLink();
      expect(leaveButtons()).toHaveLength(1);

      await traverse(-1);
      expect(leaveButtons()).toHaveLength(1);

      await answer("Stay on this page");
      expect(leaveButtons()).toHaveLength(0);
      expect(field(name).value).toBe("One");
      expect(heardByTheRouter).toEqual([]);
      expect(pushed()).toEqual([]);

      await followLink();
      await traverse(-1);
      await answer("Leave anyway");
      expect(leaveButtons()).toHaveLength(0);
      expect(heardByTheRouter).toEqual([LIST]);
      expect(pushed()).toEqual([]);
    },
  );

  it("keeps the focus in the question that is left, though Payload hands it back to the link a moment after closing its own", async () => {
    await openBetweenTwoPages({ collection: "navigation" });
    type("label", "One");
    await pass(100);
    await followLink();

    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
      queueMicrotask(() => draw(performance.now()));

      return 1;
    });

    for (const time of ["first", "second"]) {
      if (time === "second") {
        await answer("Stay on this page");
        await followLink();
      }

      const closing = new MutationObserver(() => {
        closing.disconnect();
        setTimeout(() => screen.getByText("Another page").focus(), 0);
      });

      for (const payloadQuestion of document.querySelectorAll("dialog")) {
        closing.observe(payloadQuestion, { attributeFilter: ["class"] });
      }

      await traverse(-1, async () => {
        for (let waited = 0; waited < 300; waited += 5) {
          await pass(5);
        }
      });
      expect(
        screen.getByRole("alertdialog").contains(document.activeElement),
        time,
      ).toBe(true);
    }
  });

  it.each([
    ["within 30 seconds", 29_000, false],
    ["no longer after 30 seconds", 30_000, true],
  ])(
    "lets Next's load after an agreed Back go without the browser's own question %s",
    async (_name, waited, isAsked) => {
      await agreeToBack();
      network.otherwise = failed(503);
      await pass(waited);
      navigate();
      expect(asksBeforeUnload()).toBe(isAsked);
    },
  );

  it("asks through the browser again once the last unsaved text was stored after an agreed Back", async () => {
    await agreeToBack();
    await pass(3000);
    expect(network.saves).toHaveLength(1);

    type("title", "Two");
    await pass(100);
    navigate();
    expect(asksBeforeUnload()).toBe(true);
  });
});
