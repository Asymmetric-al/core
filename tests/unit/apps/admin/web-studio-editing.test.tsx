// @vitest-environment jsdom

import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import {
  EDITING_PATH,
  LOCK_GENERATION_HEADER,
} from "../../../../apps/admin/src/cms/editor-calls";
import { observeAnnouncements } from "../../../e2e/helpers/web-studio-announcements";
import { startEditingServer } from "./web-studio-editing-server";
import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  DOC,
  field,
  formStateServer,
  openStudioEditor,
  OPENED,
  PageLink,
  pass,
  payloadForm,
  PERSON,
  router,
  saved,
  SITE,
  state,
  type,
} from "./web-studio-payload-editor";
import {
  answerFormState,
  realConfig,
  realFields,
  richText,
} from "./web-studio-real-fields";

import type { EditedCollection, Values } from "./web-studio-editing-server";

const REFRESH_MS = 300;
const LOCK_MS = 300_000;

const ME = { id: PERSON, email: "editor@example.org" };

const RIVER = {
  id: "00000000-0000-4000-8000-0000000000c2",
  email: "river@example.org",
};

const SAM = {
  id: "00000000-0000-4000-8000-0000000000c3",
  email: "sam@example.org",
};

const OTHER = "22222222-2222-4222-8222-222222222222";

const KINDS = ["pages", "navigation", "media", "forms"] as const;
const KEPT_IN_TURNS = ["pages", "navigation"] as const;

const KIND: Record<EditedCollection, { name: string; text: string }> = {
  forms: { name: "form", text: "title" },
  media: { name: "image", text: "alt" },
  navigation: { name: "menu", text: "label" },
  pages: { name: "page", text: "title" },
};

const DOCUMENTS: Record<EditedCollection, Values> = {
  forms: { title: "The title", site: SITE },
  media: { alt: "The alt", credit: "The credit", site: SITE },
  navigation: {
    items: [{ id: "link-1", kind: "link", label: "Home", sitePath: "/" }],
    label: "The label",
    purpose: "primary",
    site: SITE,
  },
  pages: {
    content: richText("The body"),
    family: "standard",
    layout: [{ id: "hero-1", blockType: "hero", headline: "The hero" }],
    site: SITE,
    slug: "about",
    title: "The title",
  },
};

let network: ReturnType<typeof connectStudio>;
let editing: ReturnType<typeof startEditingServer>;

beforeEach(() => {
  network = connectStudio();
  editing = startEditingServer(ME);
  network.otherwise = async (request) =>
    (await editing.answer(request)) ?? saved(request);
  formStateServer.answer = answerFormState;
  formStateServer.config = realConfig;
  formStateServer.editing = editing;
  formStateServer.load = async (collection, id) => {
    const { updatedAt, values } = editing.read(collection, id);

    return {
      fields: await realFields(collection, id, values),
      pageData: { updatedAt, values },
    };
  };
});

afterEach(closeStudio);

type Opening = {
  before?: () => void;
  canSave?: boolean;
  inside?: { collection: EditedCollection; id?: string };
};

async function openDocument(
  collection: EditedCollection = "pages",
  { before, canSave, inside }: Opening = {},
) {
  const load = async () => {
    const { fields, pageData } =
      (await formStateServer.load?.(collection, DOC)) ?? {};

    const link = fields?.[collection === "pages" ? "summary" : "credit"];

    if (inside && link) {
      link.customComponents = {
        Field: <PageLink {...inside} name="Open the other one" />,
      };
    }

    return { fields, pageData };
  };

  editing.store(collection, DOC, DOCUMENTS[collection], OPENED);
  before?.();

  const editor = await openStudioEditor({
    ...(await load()),
    canSave,
    collection,
  });

  let asked = 0;

  const refresh = async (order: number) => {
    const next = await load();
    await new Promise((resolve) => {
      setTimeout(resolve, REFRESH_MS);
    });

    if (order === asked) {
      editor.arrives(next);
    }
  };

  router.refresh.mockImplementation(() => {
    asked += 1;
    void refresh(asked);
  });

  return editor;
}

const NOTICE = /is editing this|editing this .* in another tab|^Nobody else/;

const notices = () =>
  screen.queryAllByRole("group", { hidden: true, name: NOTICE });

const noticeText = () => notices()[0]?.textContent;

function button(name: string, place: HTMLElement | undefined = notices()[0]) {
  if (!place) {
    throw new Error("No notice says who is editing");
  }

  return within(place).getByRole("button", { hidden: true, name });
}

async function press(control: Element) {
  if (control instanceof HTMLElement) {
    control.focus();
  }

  fireEvent.click(control);
  await pass(50);
}

const clockTime = (time: number) =>
  new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
  }).format(time);

const sentence = (collection: EditedCollection, time = Date.now()) =>
  `river@example.org is editing this ${KIND[collection].name}. Last activity: ${clockTime(time)}. You can read it here. If you take over, they can no longer save.`;

const spoken = (collection: EditedCollection) =>
  `river@example.org is editing this ${KIND[collection].name}. You can read it here. If you take over, they can no longer save.`;

const KEPT = "Your unsaved changes are still here, in this tab only.";

const sent = (method: string, path: string) =>
  editing.requests.filter(
    (request) => request.method === method && request.url.includes(path),
  );

const saves = (collection: EditedCollection) =>
  sent("PATCH", `/api/${collection}/${DOC}`);

const looks = () => sent("GET", EDITING_PATH);
const takeovers = () => sent("POST", EDITING_PATH);

const river = (collection: EditedCollection, id = DOC) =>
  editing.somebody(RIVER, collection, id, "river-tab");

function comeBackToTab() {
  act(() => {
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  });
}

function changeLate(path: string, value: string) {
  act(() => {
    payloadForm().dispatchFields({ type: "UPDATE", path, value });
    payloadForm().setModified(true);
  });
}

const saveButton = () =>
  screen.getByRole("button", { hidden: true, name: "Save" });

async function save(collection: EditedCollection) {
  if (collection !== "pages") {
    fireEvent.click(saveButton());
  }

  await pass(4000);
}

function watchReload() {
  const reload = vi.fn<() => boolean>(() => asksBeforeUnload());
  vi.stubGlobal(
    "location",
    Object.assign(new URL(window.location.href), { reload }),
  );

  return reload;
}

test.each(KINDS)(
  "keeps %s editable for the person who holds its lock",
  async (collection) => {
    const name = KIND[collection].text;
    await openDocument(collection);
    type(name, "My words");
    await pass(4000);
    expect(editing.holder(collection, DOC)).toEqual(ME);
    expect(field(name).disabled).toBe(false);
    expect(field(name).value).toBe("My words");
    expect(notices()).toEqual([]);
    expect(editing.read(collection, DOC).values[name]).toBe(
      collection === "pages" ? "My words" : `The ${name}`,
    );
  },
);

describe("opening what somebody else is editing", () => {
  it.each(KINDS)("says who holds the %s and since when", async (collection) => {
    const heard = observeAnnouncements();
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    await pass(1500);
    heard.disconnect();
    expect(noticeText()).toBe(`${sentence(collection)}Take over editing`);
    expect(
      heard.messages.filter((message) => !message.startsWith("Folders")),
    ).toEqual([spoken(collection)]);
    expect(field(KIND[collection].text).value).toBe(
      `The ${KIND[collection].text}`,
    );
    expect(
      document.querySelector("#document-locked-confirm, #take-over"),
    ).toBeNull();

    changeLate(KIND[collection].text, "Late words");
    await save(collection);
    expect(saves(collection)).toEqual([]);
  });

  it("offers no takeover without permission to save", async () => {
    await openDocument("pages", {
      before: () => river("pages").types(),
      canSave: false,
    });
    expect(noticeText()).toBe(
      `river@example.org is editing this page. Last activity: ${clockTime(Date.now())}. You can read it here.`,
    );
    expect(takeovers()).toEqual([]);
  });

  it("follows the time of the last activity in silence", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);
    const heard = observeAnnouncements();
    await pass(61_000);
    river("pages").types();
    const seen = Date.now();
    await pass(30_000);
    heard.disconnect();
    expect(noticeText()).toBe(`${sentence("pages", seen)}Take over editing`);
    expect(heard.messages).toEqual([]);
  });
});

describe("somebody takes over while I am typing", () => {
  it.each(KINDS)(
    "interrupts me once and keeps my words in the %s",
    async (collection) => {
      const name = KIND[collection].text;
      await openDocument(collection);
      type(name, "My words");
      await pass(3000);
      river(collection).takesOver();
      await pass(10_000);
      const heard = observeAnnouncements();
      field(name).focus();
      type(name, "My words go on");
      await pass(3000);

      const before = saves(collection).length;
      expect(noticeText()).toContain(KEPT);
      expect(noticeText()).toContain("river@example.org is editing this");
      expect(document.activeElement).toBe(notices()[0]);
      expect(field(name).value).toBe("My words go on");
      expect(state().badge).toBe("Not saved");

      changeLate(name, "Later still");
      await save(collection);
      await pass(35_000);
      heard.disconnect();
      expect(saves(collection)).toHaveLength(before);
      expect(heard.messages).toEqual([]);
      expect(editing.holder(collection, DOC)).toEqual(RIVER);
      expect(editing.read(collection, DOC).values[name]).toBe(
        collection === "pages" ? "My words" : `The ${name}`,
      );
    },
  );

  it("sends nothing more once the save under way was refused", async () => {
    const answer = Promise.withResolvers<undefined>();
    await openDocument("pages");
    editing.meet("PATCH", "/api/pages/", async (serve) => {
      await answer.promise;

      return serve();
    });
    type("title", "My words");
    await pass(2500);
    expect(saves("pages")).toHaveLength(1);
    river("pages").takesOver();
    comeBackToTab();
    await pass(500);
    expect(noticeText()).toContain("river@example.org is editing this page.");
    answer.resolve(undefined);
    await pass(500);
    changeLate("title", "The next letters");
    await pass(20_000);
    fireEvent(window, new Event("online"));
    comeBackToTab();
    await pass(120_000);
    expect(saves("pages")).toHaveLength(1);
    expect(noticeText()).toContain(KEPT);
    expect(state()).toEqual({
      autosave: [
        "Stopped",
        "You can only read this right now. The notice above the form says why.",
      ],
      badge: "Not saved",
    });
    expect(asksBeforeUnload()).toBe(true);
  });

  it("asks for the name when only the refused save tells", async () => {
    await openDocument("pages");
    type("title", "My words");
    await pass(1000);
    editing.meet("PATCH", "/api/pages/", (serve) => {
      river("pages").takesOver();
      editing.meet("GET", EDITING_PATH, () => {
        throw new TypeError("Failed to fetch");
      });

      return serve();
    });
    await pass(2500);
    expect(noticeText()).toBe(
      `Someone else is editing this page. We’ll check who it is again in 30 seconds. You can read it here. If you take over, they can no longer save. ${KEPT}Take over editingCompare changes`,
    );
    await pass(30_000);
    expect(noticeText()).toContain("river@example.org is editing this page.");
  });

  it("gives me the keyboard back when Save had lost it", async () => {
    await openDocument("navigation");
    type("label", "My words");
    await pass(3000);
    river("navigation").takesOver();
    saveButton().focus();
    fireEvent.click(saveButton());
    act(() => {
      saveButton().removeAttribute("disabled");
      saveButton().blur();
      saveButton().setAttribute("disabled", "");
    });
    expect(document.activeElement).toBe(document.body);
    await pass(1500);
    expect(noticeText()).toContain("river@example.org is editing this menu.");
    expect(document.activeElement).toBe(notices()[0]);
  });

  it.each(KEPT_IN_TURNS)(
    "notices that my own other tab took the %s over",
    async (collection) => {
      const name = KIND[collection].text;
      await openDocument(collection);
      type(name, "My words");
      await pass(3000);
      editing.somebody(ME, collection, DOC, "second-tab").takesOver();
      type(name, "My words go on");
      await save(collection);
      expect(noticeText()).toBe(
        `You’re editing this ${KIND[collection].name} in another tab. If you take over, that tab can no longer save. ${KEPT}Take over editingCompare changes`,
      );
    },
  );
});

describe("taking over", () => {
  it.each(KINDS)("continues in the open %s", async (collection) => {
    const name = KIND[collection].text;
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    await pass(1500);
    const before = field(name);
    const heard = observeAnnouncements();
    await press(button("Take over editing"));
    await pass(2500);
    heard.disconnect();
    expect(notices()).toEqual([]);
    expect(field(name)).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(heard.messages).toEqual([
      "Taking over…",
      `You can edit this ${KIND[collection].name} now.`,
    ]);
    expect(router.refresh).not.toHaveBeenCalled();
    expect(saves(collection)).toEqual([]);
    expect(river(collection).saves({ [name]: "River" }).status).toBe(423);

    type(name, "Mine now");
    await save(collection);
    expect(editing.read(collection, DOC).values[name]).toBe("Mine now");
    expect(notices()).toEqual([]);
  });

  async function takeBackMyWords(collection: EditedCollection) {
    const name = KIND[collection].text;
    await openDocument(collection);
    type(name, "My words");
    await pass(3000);
    river(collection).takesOver();
    await pass(10_000);
    type(name, "My words go on");
    await pass(3000);
    const before = saves(collection).length;
    await press(button("Take over editing"));
    await pass(4000);
    expect(notices()).toEqual([]);
    expect(field(name).value).toBe("My words go on");
    expect(document.activeElement).toBe(field(name));

    return { before, name };
  }

  it.each(KEPT_IN_TURNS)(
    "sends my kept words in the %s once more",
    async (collection) => {
      const { before, name } = await takeBackMyWords(collection);
      expect(saves(collection)).toHaveLength(before + 1);
      expect(
        saves(collection).at(-1)?.headers.get(LOCK_GENERATION_HEADER),
      ).toBe("2");
      expect(editing.read(collection, DOC).values[name]).toBe("My words go on");
      expect(state().badge).not.toBe("Not saved");
    },
  );

  it.each(["media", "forms"] as const)(
    "leaves my kept words in the %s to the Save button",
    async (collection) => {
      const { before, name } = await takeBackMyWords(collection);
      expect(saves(collection)).toHaveLength(before);
      expect(state().badge).toBe("Unsaved changes");
      await save(collection);
      expect(editing.read(collection, DOC).values[name]).toBe("My words go on");
      expect(state().badge).not.toBe("Unsaved changes");
    },
  );

  it.each(KINDS)("loads the newer %s first", async (collection) => {
    const name = KIND[collection].text;
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    river(collection).saves({ [name]: "River wrote this" });
    river(collection).types();
    await pass(1000);
    await press(button("Take over editing"));
    await pass(2000);
    expect(notices()).toEqual([]);
    expect(field(name).value).toBe("River wrote this");
    expect(document.activeElement).toBe(field(name));
    type(name, "River wrote this, and me");
    await save(collection);
    expect(editing.read(collection, DOC).values[name]).toBe(
      "River wrote this, and me",
    );
  });

  it.each(KINDS)(
    "transfers nothing while a newer %s and my own words meet",
    async (collection) => {
      const name = KIND[collection].text;
      await openDocument(collection);
      type(name, "My words");
      await pass(3000);
      river(collection).takesOver();
      await pass(10_000);
      type(name, "My words go on");
      await pass(3000);
      river(collection).saves({ [name]: "River wrote this" });
      river(collection).types();
      await press(button("Take over editing"));
      await pass(1000);
      expect(takeovers()).toEqual([]);
      expect(noticeText()).toContain(
        "A newer version was saved. Compare or copy your changes, then reload.",
      );
      expect(button("Compare changes")).toBeTruthy();
      expect(button("Reload")).toBeTruthy();
      expect(field(name).value).toBe("My words go on");
      expect(document.activeElement).toBe(notices()[0]);
      expect(editing.holder(collection, DOC)).toEqual(RIVER);

      const reload = watchReload();
      await press(button("Reload"));
      expect(reload).toHaveReturnedWith(true);
    },
  );

  it.each(KINDS)(
    "never drops my words in the %s without asking",
    async (collection) => {
      const name = KIND[collection].text;
      await openDocument(collection);
      type(name, "My words");
      await pass(3000);
      river(collection).takesOver();
      river(collection).saves({ [name]: "River wrote this" });
      river(collection).leaves();
      type(name, "My words go on");
      await save(collection);

      const conflict = screen.getByText("Your changes are not being saved");
      const reload = watchReload();
      fireEvent.click(button("Reload", conflict.parentElement ?? undefined));
      expect(reload).toHaveReturnedWith(true);
      expect(field(name).value).toBe("My words go on");
    },
  );

  it.each([
    ["leaves", () => river("pages").leaves()],
    ["runs out of time", () => editing.runsOut("pages", DOC)],
  ])("goes on by myself once the other person %s", async (_name, ends) => {
    await openDocument("pages");
    type("title", "My words");
    await pass(3000);
    river("pages").takesOver();
    type("title", "My words go on");
    await pass(3000);
    const before = saves("pages").length;
    ends();
    const heard = observeAnnouncements();
    await pass(32_000);
    expect(noticeText()).toBe(
      `Nobody else is editing this page now. ${KEPT}Continue editingCompare changes`,
    );
    expect(heard.messages).toEqual([
      `Nobody else is editing this page now. ${KEPT}`,
    ]);
    expect(saves("pages")).toHaveLength(before);
    await press(button("Continue editing"));
    await pass(4000);
    heard.disconnect();
    expect(takeovers()).toEqual([]);
    expect(notices()).toEqual([]);
    expect(editing.read("pages", DOC).values.title).toBe("My words go on");
  });

  it("doesn’t displace somebody who came while nobody was shown", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    river("pages").leaves();
    await pass(31_000);
    const again = button("Continue editing");
    editing.somebody(SAM, "pages", DOC).types();
    await press(again);
    await pass(1500);
    expect(takeovers()).toEqual([]);
    expect(noticeText()).toContain("sam@example.org is editing this page.");
    expect(button("Take over editing")).toBeTruthy();
  });

  const lost = (): Response => {
    throw new TypeError("Failed to fetch");
  };

  it("goes on when only the answer to the transfer was lost", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);
    editing.meet("POST", EDITING_PATH, (serve) => {
      serve();

      return lost();
    });
    const heard = observeAnnouncements();
    await press(button("Take over editing"));
    await pass(2500);
    heard.disconnect();
    expect(heard.messages).toEqual([
      "Taking over…",
      "You can edit this page now.",
    ]);
    expect(takeovers()).toHaveLength(1);
    type("title", "Mine now");
    await pass(4000);
    expect(editing.read("pages", DOC).values.title).toBe("Mine now");
    expect(saves("pages").at(-1)?.headers.get(LOCK_GENERATION_HEADER)).toBe(
      "1",
    );
  });

  it.each([
    ["pages", "a server error", () => new Response(null, { status: 500 })],
    ["navigation", "unreadable", () => new Response("<html>")],
    ["media", "lost", lost],
    ["forms", "a refusal", () => new Response(null, { status: 404 })],
  ] as const)(
    "changes nothing in the %s while each answer to a takeover is %s",
    async (collection, _name, answers) => {
      const name = KIND[collection].text;
      await openDocument(collection, {
        before: () => river(collection).types(),
      });
      await pass(1500);

      for (const answer of [answers, answers, answers]) {
        editing.meet("POST", EDITING_PATH, answer);
      }

      const heard = observeAnnouncements();
      await press(button("Take over editing"));
      await pass(2500);
      heard.disconnect();
      expect(heard.messages).toEqual([
        "Taking over…",
        "We couldn’t confirm the change. Try again.",
      ]);
      expect(noticeText()).toContain("river@example.org is editing this");
      expect(document.activeElement).toBe(button("Take over editing"));
      changeLate(name, "Not sent");
      await pass(4000);
      expect(saves(collection)).toEqual([]);
      expect(editing.holder(collection, DOC)).toEqual(RIVER);

      await press(button("Take over editing"));
      await pass(4000);
      expect(notices()).toEqual([]);
      expect(editing.holder(collection, DOC)).toEqual(ME);
      expect(field(name).value).toBe("Not sent");
    },
  );

  const lostWithTheNext = () => {
    editing.meet("GET", EDITING_PATH, lost);

    return lost();
  };

  it.each([
    ["lost", lostWithTheNext],
    ["late", () => Promise.withResolvers<Response>().promise],
  ])(
    "finds out at the second try whether a %s answer had worked",
    async (_name, ends) => {
      await openDocument("pages");
      type("title", "My words");
      await pass(3000);
      river("pages").takesOver();
      type("title", "My words go on");
      await pass(3000);
      editing.meet("POST", EDITING_PATH, (serve) => {
        serve();

        return ends();
      });
      const heard = observeAnnouncements();
      await press(button("Take over editing"));
      await pass(31_000);
      heard.disconnect();
      expect(heard.messages.slice(0, 2)).toEqual([
        "Taking over…",
        "We couldn’t confirm the change. Try again.",
      ]);
      expect(takeovers()).toHaveLength(1);
      expect(button("Compare changes")).toBeTruthy();
      expect(asksBeforeUnload()).toBe(true);
      expect(within(document.body).queryByText("Reload")).toBeNull();
      await press(document.activeElement ?? document.body);
      await pass(4000);
      expect(takeovers()).toHaveLength(1);
      expect(notices()).toEqual([]);
      expect(editing.read("pages", DOC).values.title).toBe("My words go on");
      expect(saves("pages").at(-1)?.headers.get(LOCK_GENERATION_HEADER)).toBe(
        "2",
      );
    },
  );

  it("is busy from the first moment and keeps the keyboard", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);
    editing.meet("GET", EDITING_PATH, async (serve) => {
      await new Promise((resolve) => {
        setTimeout(resolve, 5000);
      });

      return serve();
    });
    await press(button("Take over editing"));
    const busy = button("Taking over…");
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(busy);
    fireEvent.click(busy);
    await pass(6000);
    expect(takeovers()).toHaveLength(1);
    expect(notices()).toEqual([]);
  });

  it("asks again before it takes over", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);
    editing.somebody(RIVER, "pages", DOC, "river-second-tab").takesOver();
    await press(button("Take over editing"));
    await pass(1500);
    expect(takeovers().map(({ body }) => body.generation)).toEqual([1]);
    expect(notices()).toEqual([]);
    expect(editing.holder("pages", DOC)).toEqual(ME);
  });

  it("starts again when the other person saves in between", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);

    for (const title of ["One", "Two"]) {
      editing.meet("POST", EDITING_PATH, (serve) => {
        river("pages").saves({ title });

        return serve();
      });
    }

    await press(button("Take over editing"));
    await pass(2500);
    expect(takeovers()).toHaveLength(3);
    expect(notices()).toEqual([]);
    expect(field("title").value).toBe("Two");
    expect(editing.holder("pages", DOC)).toEqual(ME);
  });

  it("says so when the other person is saving all the time", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);

    for (const title of ["One", "Two", "Three"]) {
      editing.meet("POST", EDITING_PATH, (serve) => {
        river("pages").saves({ title });

        return serve();
      });
    }

    const heard = observeAnnouncements();
    await press(button("Take over editing"));
    await pass(2500);
    heard.disconnect();
    expect(heard.messages).toEqual([
      "Taking over…",
      "river@example.org is saving right now. Try again in a moment.",
    ]);
    expect(editing.holder("pages", DOC)).toEqual(RIVER);
    expect(field("title").value).toBe("The title");
    await press(button("Take over editing"));
    await pass(2500);
    expect(editing.holder("pages", DOC)).toEqual(ME);
    expect(field("title").value).toBe("Three");
  });

  it.each(KEPT_IN_TURNS)(
    "takes the %s back from my own other tab",
    async (collection) => {
      const name = KIND[collection].text;
      const secondTab = editing.somebody(ME, collection, DOC, "second-tab");
      await openDocument(collection, { before: () => secondTab.types() });
      await pass(1500);
      expect(noticeText()).toBe(
        `You’re editing this ${KIND[collection].name} in another tab. If you take over, that tab can no longer save.Take over editing`,
      );
      await press(button("Take over editing"));
      await pass(1500);
      type(name, "From this tab");
      await save(collection);
      expect(editing.read(collection, DOC).values[name]).toBe("From this tab");
      expect(secondTab.saves({ [name]: "From there" }).status).toBe(409);
    },
  );

  it.each(["media", "forms"] as const)(
    "counts both of my tabs as mine in a %s",
    async (collection) => {
      await openDocument(collection, {
        before: () =>
          editing.somebody(ME, collection, DOC, "second-tab").types(),
      });
      await pass(1500);
      expect(notices()).toEqual([]);
      expect(field(KIND[collection].text).disabled).toBe(false);
    },
  );

  it("gives the lock back when I leave after taking over", async () => {
    const editor = await openDocument("pages", {
      before: () => river("pages").types(),
    });

    await press(button("Take over editing"));
    await pass(1500);
    window.history.replaceState(null, "", "/web-studio/collections/pages");
    await editor.leaveForGood();
    expect(editing.holder("pages", DOC)).toBeUndefined();
  });
});

describe("asking who is editing", () => {
  it("looks at opening, at the first change and after a pause", async () => {
    await openDocument("pages");
    await pass(5000);
    expect(looks()).toHaveLength(1);
    type("title", "One");
    await pass(1000);
    expect(looks()).toHaveLength(2);
    await pass(1500);
    expect(looks()).toHaveLength(3);
    type("title", "One two");
    await pass(20_000);
    type("title", "One two three");
    await pass(20_000);
    expect(looks()).toHaveLength(3);
    await pass(45_000);
    type("title", "One two three four");
    await pass(3000);
    expect(looks()).toHaveLength(5);
    comeBackToTab();
    await pass(500);
    expect(looks()).toHaveLength(6);
  });

  it("looks every ten seconds of typing where nothing saves by itself", async () => {
    await openDocument("forms");
    type("title", "0");
    await pass(3000);
    const before = looks().length;

    for (let second = 1; second <= 20; second += 1) {
      type("title", String(second));
      await pass(1000);
    }

    expect(looks()).toHaveLength(before + 2);
  });

  it("gives up no hold because the answer is missing", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);
    editing.meet("GET", EDITING_PATH, () => {
      throw new TypeError("Failed to fetch");
    });
    await pass(31_000);
    expect(noticeText()).toContain("river@example.org is editing this page.");
    await pass(LOCK_MS);
    expect(noticeText()).toBe(
      "Nobody else is editing this page now.Continue editing",
    );
  });
});

describe("one document over another", () => {
  async function openInside(
    below: EditedCollection,
    above: EditedCollection,
    before: () => void,
    isNew = false,
  ) {
    editing.store(above, OTHER, DOCUMENTS[above], OPENED);
    await openDocument(below, {
      before,
      inside: { collection: above, id: isNew ? undefined : OTHER },
    });
    fireEvent.click(
      screen.getByRole("button", { hidden: true, name: "Open the other one" }),
    );
    await pass(1500);
    const drawer = document.querySelector<HTMLElement>(".doc-drawer");

    if (!drawer) {
      throw new Error("No document opened above the other one");
    }

    return drawer;
  }

  const own = (root: ParentNode, name: string) => {
    const input = root.querySelector<HTMLInputElement>(`input[name="${name}"]`);

    if (!input) {
      throw new Error(`No ${name} field here`);
    }

    return input;
  };

  it.each(["pages", "media"] as const)(
    "takes over the %s above, not the page below",
    async (above) => {
      const drawer = await openInside("pages", above, () =>
        river(above, OTHER).types(),
      );

      const [notice, ...more] = notices();
      expect(more).toEqual([]);
      expect(drawer.contains(notice ?? null)).toBe(true);
      await press(button("Take over editing", notice));
      await pass(1500);
      expect(takeovers().map(({ body }) => body.id)).toEqual([OTHER]);
      expect(editing.holder(above, OTHER)).toEqual(ME);
      expect(editing.holder("pages", DOC)).toBeUndefined();
      expect(notices()).toEqual([]);
      expect(document.activeElement).toBe(own(drawer, KIND[above].text));
    },
  );

  it("offers only Reload for a newer version in a drawer", async () => {
    const drawer = await openInside("pages", "pages", () =>
      river("pages", OTHER).types(),
    );

    river("pages", OTHER).saves({ title: "River wrote this" });
    river("pages", OTHER).types();
    await press(button("Take over editing"));
    await pass(1000);
    expect(takeovers()).toEqual([]);
    expect(noticeText()).toBe(
      `river@example.org is editing this page. Last activity: ${clockTime(Date.now())}. You can read it here. A newer version was saved. Reload to edit it.Reload`,
    );
    expect(drawer.contains(notices()[0] ?? null)).toBe(true);
  });
});

describe("leaving and coming back", () => {
  it("says nothing about unsaved changes that are gone", async () => {
    const editor = await openDocument("pages");
    type("title", "My words");
    await pass(3000);
    river("pages").takesOver();
    type("title", "My words go on");
    await pass(3000);
    expect(noticeText()).toContain(KEPT);
    await editor.leave();
    await editor.returnTo();
    await pass(1500);
    expect(field("title").value).toBe("My words");
    expect(noticeText()).toBe(`${sentence("pages")}Take over editing`);
  });

  it("finds the page free when the other person left meanwhile", async () => {
    const editor = await openDocument("pages", {
      before: () => river("pages").types(),
    });

    await pass(1000);
    await editor.leave();
    river("pages").leaves();
    await editor.returnTo();
    await pass(1500);
    expect(notices()).toEqual([]);
    type("title", "Mine now");
    await pass(4000);
    expect(editing.read("pages", DOC).values.title).toBe("Mine now");
  });
});
