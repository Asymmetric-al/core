// @vitest-environment jsdom

import { act, fireEvent, screen, within } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  $getRoot,
  getNearestEditorFromDOMNode,
} from "../../../../apps/admin/node_modules/@payloadcms/richtext-lexical/dist/lexical-proxy/lexical.js";
import { newPublicForm } from "../../../../packages/lib/cms/public-form";
import { installPopovers } from "./web-studio-browser";
import {
  closeStudio,
  DOC,
  field,
  OPENED,
  pass,
  payloadForm,
  router,
  SITE,
} from "./web-studio-payload-editor";
import { richText } from "./web-studio-real-fields";
import {
  button,
  comeBackToTab,
  connectEditing,
  KINDS,
  ME,
  notices,
  noticeText,
  openDocument,
  press,
  river,
  saves,
} from "./web-studio-takeover";

import type {
  EditedCollection,
  EditingServer,
  Values,
} from "./web-studio-editing-server";

const SECOND_SITE = "33333333-3333-4333-8333-333333333399";
const PARENT = "55555555-5555-4555-8555-555555555555";
const FORM = "66666666-6666-4666-8666-666666666666";
const PICTURE = "88888888-8888-4888-8888-888888888888";

const inquiry = newPublicForm("general_inquiry");

const definition = {
  ...inquiry,
  questions: [
    ...inquiry.questions,
    {
      id: "00000000-0000-4000-8000-0000000000d1",
      type: "single",
      label: "How did you hear about us?",
      help: "",
      required: false,
      choices: [
        { id: "00000000-0000-4000-8000-0000000000d2", label: "A friend" },
        { id: "00000000-0000-4000-8000-0000000000d3", label: "A letter" },
      ],
    },
  ],
};

const node = (kind: string, values: Values): Values => ({
  type: kind,
  direction: null,
  format: "",
  indent: 0,
  version: 1,
  ...values,
});

const words = (text: string): Values => ({
  type: "text",
  detail: 0,
  format: 0,
  mode: "normal",
  style: "",
  text,
  version: 1,
});

const FULL_TEXT: Values = {
  root: node("root", {
    children: [
      node("list", {
        children: [
          node("listitem", {
            checked: false,
            children: [words("A box to tick")],
            value: 1,
          }),
        ],
        listType: "check",
        start: 1,
        tag: "ul",
      }),
      { type: "horizontalrule", version: 1 },
      {
        type: "video",
        version: 1,
        provider: "youtube",
        videoId: "dQw4w9WgXcQ",
        start: 0,
        disposition: "captions",
        children: [{ type: "text", version: 1, text: "A clip" }],
      },
      node("paragraph", { children: [words("The body")] }),
    ],
  }),
};

const SECTIONS: Values[] = [
  {
    id: "hero",
    blockType: "hero",
    eyebrow: "The eyebrow",
    headline: "The hero",
    subheading: "The subheading",
    backgroundImage: PICTURE,
    primaryCtaLabel: "Give",
    primaryCtaHref: "/give",
  },
  {
    id: "text",
    blockType: "rich-text",
    heading: "The heading",
    body: richText("The section"),
  },
  {
    id: "feature",
    blockType: "media-feature",
    title: "The feature",
    body: "The words",
    media: PICTURE,
    mediaCaption: "The caption",
  },
  {
    id: "gallery",
    blockType: "gallery",
    images: [
      { id: "image-1", media: PICTURE },
      { id: "image-2", media: PICTURE },
    ],
  },
  {
    id: "call",
    blockType: "call-to-action",
    headline: "The call",
    copy: "The copy",
    buttonLabel: "Go",
    buttonHref: "/go",
    openInNewTab: false,
  },
  {
    id: "cards",
    blockType: "cards",
    heading: "The cards",
    introduction: "The introduction",
    items: [
      {
        id: "card-1",
        title: "The card",
        text: "The text",
        buttonLabel: "Read",
        buttonHref: "/read",
        openInNewTab: false,
      },
    ],
  },
  {
    id: "faq",
    blockType: "faq",
    heading: "The questions",
    items: [{ id: "faq-1", question: "Why?", answer: "Because" }],
  },
  {
    id: "stats",
    blockType: "impact-stats",
    heading: "The numbers",
    items: [{ id: "stat-1", label: "People", value: "12", description: "" }],
  },
  {
    id: "quote",
    blockType: "testimonial",
    quote: "The quote",
    attribution: "Sam",
  },
  { id: "form", blockType: "form", form: FORM },
];

const FULL: Record<EditedCollection, Values> = {
  forms: { definition, confirmationPage: PARENT },
  media: { folder: "Trips" },
  navigation: {
    items: [
      { id: "home", kind: "link", label: "Home", sitePath: "/" },
      {
        id: "web",
        kind: "link",
        label: "Web",
        href: "https://example.org",
        openInNewTab: true,
      },
      {
        id: "group",
        kind: "group",
        label: "Group",
        links: [{ id: "inner", label: "Inner", page: PARENT }],
      },
    ],
  },
  pages: {
    articleDate: "2026-11-30",
    content: FULL_TEXT,
    family: "article",
    layout: SECTIONS,
    parentPage: PARENT,
    seoDescription: "The search text",
    summary: "The summary",
  },
};

let lists: Map<string, Values>;

const TEXT_BOX =
  'textarea, input:is([type="text"], [type="date"]):not([role="combobox"])';

const CONTROL = `${TEXT_BOX}, button, [role="combobox"], [role="checkbox"], input[type="checkbox"], [data-lexical-editor]`;

let editing: EditingServer;
let network: ReturnType<typeof connectEditing>["network"];

beforeAll(installPopovers);

beforeEach(() => {
  ({ editing, network } = connectEditing());

  lists = new Map<string, Values>([
    [
      "sites",
      {
        sites: [
          { id: SITE, label: "The website" },
          { id: SECOND_SITE, label: "The second website" },
        ],
      },
    ],
    ["page-publication", { states: {}, visibility: {}, paths: {} }],
  ]);

  network.session = (pathname) => {
    const list = lists.get(pathname.split("/api/web-studio/")[1] ?? "");

    return list ? Response.json(list) : null;
  };

  editing.store(
    "pages",
    PARENT,
    { family: "standard", site: SITE, slug: "parent", title: "The parent" },
    OPENED,
  );
  editing.store("media", PICTURE, { alt: "A bridge", site: SITE }, OPENED);
  editing.store(
    "forms",
    FORM,
    { definition, site: SITE, title: "Ask us" },
    OPENED,
  );
});

afterEach(closeStudio);

async function hold(collection: EditedCollection) {
  river(collection).types();
  comeBackToTab();
  await pass(1500);
  expect(noticeText()).toContain("river@example.org is editing this");
}

async function takeOver(collection: EditedCollection) {
  await press(button("Take over editing"));
  await pass(2500);
  expect(notices()).toEqual([]);
  expect(editing.holder(collection, DOC)).toEqual(ME);
}

const isOff = (control: Element) =>
  control.closest("fieldset[disabled]") !== null ||
  control.hasAttribute("disabled") ||
  control.getAttribute("aria-disabled") === "true";

const named = (control: Element) =>
  control.getAttribute("name") ??
  control.getAttribute("aria-label") ??
  (control.textContent || control.id);

function controls(selector = CONTROL) {
  const areas = [
    ...document.querySelectorAll(".document-fields"),
    ...screen.queryAllByRole("region", { hidden: true, name: "Page address" }),
  ];

  return areas
    .flatMap((area) => [...area.querySelectorAll<HTMLElement>(selector)])
    .filter((control) => !control.closest('[aria-hidden="true"]'));
}

const look = () =>
  controls()
    .map(
      (control) =>
        `${named(control)}: ${isOff(control) ? "off" : "on"}, ${control.hasAttribute("readonly") ? "only to read" : "to change"}`,
    )
    .sort();

const KEYS = ["ArrowDown", "Enter", "Delete", "Backspace", " "];

function tryToChange(control: HTMLElement) {
  fireEvent.mouseDown(control, { clientX: 5 });
  fireEvent.mouseUp(control, { clientX: 5 });
  fireEvent.click(control, { clientX: 5 });

  for (const key of KEYS) {
    fireEvent.keyDown(control, { key });
    fireEvent.keyUp(control, { key });
  }

  fireEvent.paste(control, {
    clipboardData: {
      files: [],
      getData: () => "Pasted",
      types: ["text/plain"],
    },
  });
}

const contents = () => JSON.stringify(payloadForm().getData());

const STILL_USABLE: Record<EditedCollection, string[]> = {
  forms: ["Purpose", "Questions", "Delivery", "Confirmation", "Review"],
  media: [],
  navigation: [],
  pages: [
    "Collapse All: Layout",
    "Show All: Layout",
    "More options",
    "Copy Field",
    "Toggle block",
    "Collapse",
    "Answer the questions",
    "Collapse All: Images",
    "Show All: Images",
    "Collapse All: Cards",
    "Show All: Cards",
    "Collapse All: Items",
    "Show All: Items",
    "A box to tick",
  ],
};

const isText = (control: Element) =>
  control.matches(`${TEXT_BOX}, [data-lexical-editor]`);

describe("the fields of a document that somebody else edits", () => {
  it.each(KINDS)("can be read and not changed in the %s", async (kind) => {
    await openDocument(kind, { values: FULL[kind] });
    const before = look();
    const stored = contents();
    await hold(kind);

    const unreadable = controls(TEXT_BOX).filter(
      (box) => isOff(box) || !box.hasAttribute("readonly"),
    );

    const usable = controls().filter(
      (control) => !isText(control) && !isOff(control),
    );

    expect(unreadable.map(named)).toEqual([]);
    expect([...new Set(usable.map(named))]).toEqual(STILL_USABLE[kind]);
    await takeOver(kind);
    expect(look()).toEqual(before);

    river(kind).takesOver();
    await hold(kind);

    const changed: string[] = [];
    let last = stored;

    for (const control of controls()) {
      if (!isOff(control)) {
        tryToChange(control);
      }

      if (contents() !== last) {
        last = contents();
        changed.push(named(control));
      }
    }

    await pass(1000);
    expect(changed).toEqual([]);
    await takeOver(kind);
    await pass(10_000);
    expect(contents()).toBe(stored);
    expect(saves(kind)).toEqual([]);
  });

  it("keep the address card readable on a wide screen", async () => {
    await openDocument("pages", { values: FULL.pages });
    vi.stubGlobal("matchMedia", () => ({
      addEventListener: vi.fn(),
      matches: true,
      removeEventListener: vi.fn(),
    }));
    await hold("pages");
    const card = screen.getByRole("region", { name: "Page address" });
    const [address] = card.querySelectorAll<HTMLInputElement>("input");
    const parent = within(card).getByRole("button", { name: /^Parent page/ });
    expect(address?.name).toBe("slug");
    expect(address?.readOnly).toBe(true);
    expect(address?.disabled).toBe(false);
    expect(isOff(parent)).toBe(true);
    await takeOver("pages");
    expect(address?.readOnly).toBe(false);
    expect(isOff(parent)).toBe(false);
  });

  it("keep the questions about a picture, which belong to the picture", async () => {
    lists.set("media/answers", {});
    await openDocument("pages", { values: { layout: SECTIONS.slice(0, 1) } });
    await hold("pages");

    const panel = screen.getByRole("region", {
      hidden: true,
      name: "Where this picture may be shown",
    });

    expect(within(panel).getAllByRole("button").some(isOff)).toBe(false);
  });
});

describe("the text of a page that somebody else edits", () => {
  const box = (name = "Body text") => {
    const root = document.querySelector<HTMLElement>(
      `[data-lexical-editor][aria-label="${name}"]`,
    );

    if (!root) {
      throw new Error(`No ${name}`);
    }

    return root;
  };

  function write(text: string, root = box()) {
    act(() => {
      getNearestEditorFromDOMNode(root)?.update(
        () => {
          $getRoot().selectEnd().insertText(text);
        },
        { discrete: true },
      );
    });
  }

  const marks = (root = box()) =>
    Object.fromEntries(
      ["aria-readonly", "contenteditable", "role", "tabindex"].map((name) => [
        name,
        root.getAttribute(name),
      ]),
    );

  const READ_ONLY = {
    "aria-readonly": "true",
    contenteditable: "false",
    role: "textbox",
    tabindex: "0",
  };

  it("stays one text box that the keyboard can reach", async () => {
    await openDocument("pages", { values: { content: FULL_TEXT } });
    const before = marks();
    await hold("pages");
    expect(marks()).toEqual(READ_ONLY);
    expect(
      box().querySelectorAll('[role="textbox"], [tabindex="0"], button'),
    ).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Add video" })).toBeNull();
    await takeOver("pages");
    expect(marks()).toEqual(before);
    expect(before.contenteditable).toBe("true");
  });

  it("ticks no box", async () => {
    const read = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) => {
        const style = read(element);

        if (pseudo) {
          style.width = "20px";
        }

        return style;
      },
    );
    await openDocument("pages", { values: { content: FULL_TEXT } });
    const tick = () => within(box()).getByRole("checkbox", { hidden: true });
    fireEvent.click(tick(), { clientX: 5 });
    await pass(1000);
    expect(tick().getAttribute("aria-checked")).toBe("true");
    await pass(3000);
    river("pages").takesOver();
    await hold("pages");
    fireEvent.click(tick(), { clientX: 5 });
    await pass(1000);
    expect(tick().getAttribute("aria-checked")).toBe("true");
  });

  it("takes back what a window adds that was still open", async () => {
    await openDocument();
    await hold("pages");
    write(" and a late picture");
    await pass(1000);
    expect(box().textContent).toBe("The body");
    await takeOver("pages");
    write(" goes on");
    await pass(4000);
    expect(JSON.stringify(saves("pages").at(-1)?.body.content)).toContain(
      '"The body goes on"',
    );
  });

  it("keeps the letters typed right before, and sends them with the next", async () => {
    await openDocument();
    write(" first");
    await pass(3000);
    expect(saves("pages")).toHaveLength(1);
    river("pages").takesOver();
    write(" second");
    await hold("pages");
    expect(box().textContent).toBe("The body first second");
    await takeOver("pages");
    expect(box().textContent).toBe("The body first second");
    write(" third");
    await pass(4000);
    expect(JSON.stringify(editing.read("pages", DOC).values.content)).toContain(
      '"The body first second third"',
    );
  });

  it("is read-only from the start, and after newer data too", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1000);
    expect(marks()).toEqual(READ_ONLY);
    river("pages").saves({ content: richText("The newer body") });
    river("pages").types();
    router.refresh();
    await pass(2000);
    expect(box().textContent).toBe("The newer body");
    expect(marks()).toEqual(READ_ONLY);
    await takeOver("pages");
    expect(marks().contenteditable).toBe("true");
    write(" goes on");
    await pass(4000);
    expect(JSON.stringify(editing.read("pages", DOC).values.content)).toContain(
      '"The newer body goes on"',
    );
  });

  it("closes the link window, whose button would change the text", async () => {
    await openDocument();
    const open = () => document.querySelectorAll(".drawer--is-open");
    fireEvent.click(
      screen.getByRole("button", { hidden: true, name: "Edit link" }),
    );
    await pass(1000);
    expect(open()).toHaveLength(1);
    await hold("pages");
    expect(open()).toHaveLength(0);
  });

  it("keeps the words in the video window, and inserts them later", async () => {
    await openDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add video" }));
    await pass(300);
    const dialog = screen.getByRole("dialog", { name: "Add video" });

    const fill = (label: string, value: string) =>
      fireEvent.change(within(dialog).getByLabelText(label), {
        target: { value },
      });

    fill("Video link", "https://youtu.be/dQw4w9WgXcQ");
    fill("Video title", "A clip");
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "The video has captions" }),
    );
    await hold("pages");

    const insert = within(dialog).getByRole("button", { name: "Insert video" });
    expect(isOff(insert)).toBe(true);
    expect(within(dialog).getByLabelText("Video title")).toHaveProperty(
      "value",
      "A clip",
    );
    await takeOver("pages");
    expect(isOff(insert)).toBe(false);
    fireEvent.click(insert);
    await pass(4000);
    expect(JSON.stringify(editing.read("pages", DOC).values.content)).toContain(
      '"dQw4w9WgXcQ"',
    );
  });
});

describe("the sections of a page that somebody else edits", () => {
  it("offer no undo for a section the other person removed", async () => {
    await openDocument("pages", { values: { layout: SECTIONS.slice(0, 2) } });
    await hold("pages");
    river("pages").saves({ layout: SECTIONS.slice(0, 1) });
    river("pages").types();
    router.refresh();
    await pass(2000);
    expect(document.querySelectorAll('[id^="layout-row-"]')).toHaveLength(1);
    await takeOver("pages");
    expect(
      screen.queryByRole("button", { hidden: true, name: "Undo removal" }),
    ).toBeNull();
  });
});

describe("the links of a menu that somebody else edits", () => {
  const link = (name: string) =>
    screen.getByRole("button", { hidden: true, name });

  it("hand the keyboard to the notice when their buttons are turned off", async () => {
    await openDocument("navigation", { values: FULL.navigation });
    link("Move Web up").focus();
    await hold("navigation");
    expect(document.activeElement).toBe(notices()[0]);
  });

  it("keep the undo of a removal without moving the keyboard to it", async () => {
    await openDocument("navigation", { values: FULL.navigation });
    fireEvent.click(link("Remove Web"));
    await pass(1000);
    expect(document.activeElement).toBe(link("Undo removal"));
    river("navigation").takesOver();
    await hold("navigation");
    expect(isOff(link("Undo removal"))).toBe(true);
    await takeOver("navigation");
    expect(isOff(link("Undo removal"))).toBe(false);
    expect(document.activeElement).toBe(field("label"));
  });
});

describe("the other actions of a page that somebody else edits", () => {
  const RELEASE = "77777777-7777-4777-8777-777777777777";
  let posts: Map<string, string>;

  beforeEach(() => {
    posts = new Map();
    lists.set("heads", {
      canPublish: true,
      canReplace: false,
      confirmationScope: "the-scope",
      head: {
        id: FORM,
        headRevision: 1,
        path: "/about",
        publishedAt: OPENED,
        reach: "listed",
        releaseId: RELEASE,
        sourceUpdatedAt: OPENED,
        sourceVersionId: PARENT,
        status: "live",
        updatedAt: OPENED,
        withdrawalCause: null,
      },
      latestVersionId: PARENT,
      latestVersionUpdatedAt: OPENED,
      plannedPath: "/about",
      orgDefaultReach: "listed",
      siteHost: "www.example.org",
      siteNavigations: [],
    });
    lists.set("old-addresses", { hidden: 0, more: false, rows: [] });
    lists.set("publish", { intentId: FORM, pageReleaseId: RELEASE });
    lists.set("withdraw", { status: "withdrawn", withdrawnReleaseId: RELEASE });

    const answer = window.fetch;
    window.fetch = async (input, init) => {
      const address = input instanceof Request ? input.url : String(input);

      if (init?.method === "POST") {
        const request = new Request(new URL(address, window.location.href), {
          body: init.body,
          method: "POST",
        });

        posts.set(
          address.split("/api/web-studio/")[1] ?? "",
          await request.text(),
        );
      }

      return await answer(input, init);
    };
  });

  async function open(action: string, title: string) {
    await openDocument();
    await hold("pages");
    fireEvent.click(screen.getByRole("button", { name: action }));
    await pass(500);

    return within(screen.getByRole("dialog", { name: title }));
  }

  it("still publish it", async () => {
    const dialog = await open("Publish", "Publish page");
    const choice = dialog.getByRole("radio", { name: /^Link only/ });
    fireEvent.click(choice);
    await pass(50);
    expect(choice.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(dialog.getByRole("button", { name: "Publish now" }));
    await pass(1000);
    expect(JSON.parse(posts.get("publish") ?? "{}")).toMatchObject({
      reach: "link_only",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("still withdraw it", async () => {
    const dialog = await open("Withdraw", "Withdraw from the website");
    fireEvent.change(dialog.getByLabelText("Reason"), {
      target: { value: "The date is wrong" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Withdraw now" }));
    await pass(1000);
    expect(JSON.parse(posts.get("withdraw") ?? "{}")).toMatchObject({
      reason: "The date is wrong",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("still fix an old web address", async () => {
    const dialog = await open("Old web addresses", "Old web addresses");
    fireEvent.click(
      dialog.getByRole("button", { name: "Fix an old web address" }),
    );
    await pass(300);
    const address = dialog.getByLabelText("Old web address");
    expect(fireEvent.paste(address)).toBe(true);
    fireEvent.change(address, { target: { value: "/old-page" } });
    expect(address).toHaveProperty("value", "/old-page");
  });
});
