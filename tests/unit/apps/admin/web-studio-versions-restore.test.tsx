// @vitest-environment jsdom

import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { observeAnnouncements } from "../../../e2e/helpers/web-studio-announcements";
import { webStudioRefusalResponse } from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import { EDITING_PATH } from "../../../../apps/admin/src/cms/editor-calls";
import { comparePages } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/page-comparison";
import { readSaveStatus } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-save-status";
import { PageHistory } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/PageHistory";
import {
  loadedSaveKey,
  refuseLoadedSave,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-loaded-save";
import { never, wait } from "./web-studio-deletion";
import { LOCKS_PATH, startEditingServer } from "./web-studio-editing-server";
import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  field,
  formStateServer,
  saved,
  state,
  type,
  DOC,
  failed,
  held,
  OPENED,
  PERSON,
  SITE,
  openStudioEditor,
  pass,
} from "./web-studio-payload-editor";

import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";

const VERSION = "77777777-7777-4777-8777-777777777777";
const OLDER = "2026-12-01T07:00:00.000Z";
const NEWER = "2026-12-01T09:00:00.000Z";
const UNCONFIRMED = /choose restore as a new draft again/i;
const CHECKED = { "x-asym-web-studio-receipt-checked": "1" };

const ME = { id: PERSON, email: "editor@example.org" };

const RIVER = {
  id: "00000000-0000-4000-8000-0000000000c2",
  email: "river@example.org",
};

type StudioEditor = Awaited<ReturnType<typeof openStudioEditor>>;

let network: ReturnType<typeof connectStudio>;
let editing: ReturnType<typeof startEditingServer>;

beforeEach(() => {
  network = connectStudio();
});

afterEach(closeStudio);

const sent = (header: "loaded-at" | "save-key") =>
  network.saves.map(({ headers }) =>
    headers.get(`x-asym-web-studio-${header}`),
  );

const sendRestore = () =>
  window.fetch(`/web-studio/api/pages/versions/${VERSION}?draft=true`, {
    method: "POST",
  });

async function restore() {
  await act(async () => {
    await sendRestore();
  });
}

function expectUnconfirmed(isUnconfirmed: boolean) {
  expect(screen.queryAllByText(UNCONFIRMED)).toHaveLength(
    isUnconfirmed ? 1 : 0,
  );
  expect(asksBeforeUnload()).toBe(isUnconfirmed);
}

async function loseRestore() {
  const versions = await openStudioEditor({ versionId: VERSION });
  network.answers.push(disconnected);
  await restore();
  expectUnconfirmed(true);

  return versions;
}

describe("AL-1349: a restore without an answer, in Payload's own document provider", () => {
  it.each([
    ["comes with the return", false],
    ["arrives after the return", true],
  ])(
    "forgets it when a newer version %s, and restores from that version",
    async (_when, isLate) => {
      const versions = await loseRestore();
      await versions.leave();
      await versions.returnTo(isLate ? undefined : { updatedAt: NEWER });

      if (isLate) {
        expectUnconfirmed(true);
        await versions.pageDataArrives({ updatedAt: NEWER });
      }

      expectUnconfirmed(false);
      await restore();
      expect(sent("loaded-at")).toEqual([OPENED, NEWER]);
      expect(new Set(sent("save-key")).size).toBe(2);
      expectUnconfirmed(false);
    },
  );

  it.each([
    ["the same time", OPENED],
    ["the same time in another time zone", "2026-12-01T10:00:00.000+02:00"],
    ["an older time", OLDER],
  ])(
    "asks again with the original request when the page shows %s",
    async (_time, updatedAt) => {
      const versions = await loseRestore();
      await versions.leave();
      await versions.returnTo({ updatedAt });
      expectUnconfirmed(true);
      await versions.pageDataArrives({ updatedAt });
      expectUnconfirmed(true);

      await restore();
      expect(sent("loaded-at")).toEqual([OPENED, OPENED]);
      expect(new Set(sent("save-key")).size).toBe(1);
      expectUnconfirmed(false);
    },
  );

  it.each([
    ["first", false],
    ["repeated", true],
  ])(
    "forgets a %s restore whose answer gets lost after a newer version arrived",
    async (_which, isRepeated) => {
      const versions = isRepeated
        ? await loseRestore()
        : await openStudioEditor({ versionId: VERSION });

      const gate = held();
      network.answers.push(gate.answer);
      const answer = sendRestore();
      await pass(50);
      await versions.pageDataArrives({ updatedAt: NEWER });
      gate.release(disconnected);
      await act(async () => {
        await answer;
      });
      expectUnconfirmed(false);
      await restore();
      expect(sent("loaded-at").slice(-2)).toEqual([OPENED, NEWER]);
      expect(new Set(sent("save-key")).size).toBe(2);
      expectUnconfirmed(false);
    },
  );
});

function historyAnswers(
  updatedAt: string,
  selected: JsonBodyObject = {},
  current: JsonBodyObject = {},
) {
  network.session = (pathname) =>
    pathname.endsWith("/page-history")
      ? Response.json({
          entries: [
            {
              id: VERSION,
              title: "Earlier",
              cause: "Saved",
              by: "A Benitez",
              savedAt: OLDER,
              published: false,
              live: false,
              current: false,
            },
          ],
          current: { title: "Today", updatedAt, ...current },
          selected: { title: "Earlier", ...selected },
          publicationKnown: true,
        })
      : null;
}

const restoreButton = () =>
  screen.getByRole("button", { name: "Restore as a new draft" });

async function compare(
  updatedAt = OPENED,
  selected: JsonBodyObject = {},
  current: JsonBodyObject = {},
) {
  historyAnswers(updatedAt, selected, current);
  await openStudioEditor({ versionId: VERSION, versionView: <PageHistory /> });

  return restoreButton();
}

async function confirmRestore(trigger: HTMLElement) {
  fireEvent.click(trigger);
  await pass(100);
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  await pass(300);
}

const stale = {
  code: "stale_document",
  collection: "pages",
  loadedAt: OPENED,
  savedAt: NEWER,
  id: DOC,
} as const;

function pageAlerts(hidden = false) {
  return screen
    .queryAllByRole("alert", { hidden })
    .map((alert) => alert.textContent?.trim())
    .filter(Boolean);
}

describe("Restore from the page comparison", () => {
  it.each(["newer comparison", "recorded conflict"])(
    "offers a focused way to compare again without a write after a %s",
    async (reason) => {
      const trigger = await compare(
        reason === "newer comparison" ? NEWER : OPENED,
      );

      if (reason === "recorded conflict") {
        act(() => refuseLoadedSave(loadedSaveKey("pages", DOC), stale));
      }

      await confirmRestore(trigger);
      expect(network.saves).toHaveLength(0);
      const dialog = within(screen.getByRole("dialog"));
      expect(dialog.getByRole("alert").textContent).toContain(
        "The draft has changed",
      );
      expect(dialog.getByRole("button", { name: "Reload and compare" })).toBe(
        document.activeElement,
      );
      expect(dialog.queryByRole("button", { name: "Confirm" })).toBeNull();
    },
  );

  it("reports a newer draft when the draft changes during a page restore", async () => {
    const trigger = await compare();
    network.answers.push(
      failed(409, { errors: [{ message: "Newer", data: stale }] }),
    );
    await confirmRestore(trigger);
    expect(pageAlerts()).toEqual([
      expect.stringContaining("The draft has changed"),
    ]);
    expect(
      screen.queryByText(/your changes are not being saved|your last change/i),
    ).toBeNull();
  });

  it("repeats the other-tab advice beside the page restore action on every attempt", async () => {
    const trigger = await compare();

    const moved = failed(409, {
      errors: [
        {
          message: "Moved",
          data: { ...stale, code: "editing_moved", savedAt: OPENED },
        },
      ],
    });

    network.answers.push(moved, moved);

    for (const count of [1, 2]) {
      await confirmRestore(trigger);
      expect(pageAlerts()).toEqual([
        expect.stringContaining(
          "Save and close it there, or open the page and take over editing.",
        ),
      ]);
      expect(
        screen.queryByText(
          /changes are not being saved|unsaved changes|draft has changed/i,
        ),
      ).toBeNull();
      expect(network.saves).toHaveLength(count);
    }
  });

  it("explains the first refused restore in the dialog and the next one on the page", async () => {
    const trigger = await compare();
    const refuse = () => webStudioRefusalResponse("site_mismatch");
    network.answers.push(refuse, refuse);

    await confirmRestore(trigger);

    const dialog = screen.getByRole("alertdialog", {
      name: "This page is for a website that isn't open now",
    });

    expect(pageAlerts(true)).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Not now" }));
    await pass(300);
    expect(screen.queryByText(/The draft has changed/)).toBeNull();
    expect(pageAlerts()).toEqual([]);
    expect(network.saves).toHaveLength(1);

    await confirmRestore(trigger);
    expect(network.saves).toHaveLength(2);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(pageAlerts()).toEqual([
      expect.stringContaining("Switch back to the original website"),
    ]);
  });

  it.each([408, 425, 429])(
    "does not call an answered %i restore unconfirmed",
    async (status) => {
      const trigger = await compare();
      network.answers.push(failed(status));
      await confirmRestore(trigger);

      const [message] = pageAlerts();
      expect(message).not.toMatch(/confirm|save again/i);
      expect(message).toContain("server is busy");
      expect(message).toContain("Restore as a new draft");
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it.each([
    [403, "You are not allowed to perform this action."],
    [404, "Not Found"],
  ])(
    "says that the version is gone when the server answers a restore with %i",
    async (status, message) => {
      const trigger = await compare();
      network.answers.push(failed(status, { errors: [{ message }] }));
      await confirmRestore(trigger);

      expect(pageAlerts()).toEqual([
        "This version is no longer available to you.",
      ]);
      expect(screen.queryByText(message)).toBeNull();
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it("announces a lost answer once and returns focus to the action that checks it", async () => {
    const trigger = await compare();
    network.answers.push(disconnected, failed(423, undefined, CHECKED));
    await confirmRestore(trigger);
    expectUnconfirmed(true);
    expect(pageAlerts()).toHaveLength(1);
    expect(trigger).toBe(document.activeElement);
    await confirmRestore(trigger);
    expect(sent("loaded-at")).toEqual([OPENED, OPENED]);
    expect(new Set(sent("save-key")).size).toBe(1);
    expectUnconfirmed(false);
    expect(pageAlerts()).toEqual([
      expect.stringContaining("Someone else is editing"),
    ]);
  });

  it("announces the confirmed save once when another save came later", async () => {
    const trigger = await compare();

    network.answers.push(disconnected, () =>
      Response.json(
        { errors: [{ data: { ...stale, acknowledgedAt: OPENED } }] },
        { status: 409 },
      ),
    );

    await confirmRestore(trigger);
    await confirmRestore(trigger);
    expect(new Set(sent("save-key")).size).toBe(1);
    expect(pageAlerts()).toEqual([
      expect.stringContaining("Your last change was saved."),
    ]);
    expectUnconfirmed(false);
  });

  it("keeps a person's initial in the author line", async () => {
    await compare();
    expect(screen.getByText("Saved by A Benitez")).toBeTruthy();
  });
});

test.each([
  ["no_session", "Sign in again"],
  ["site_mismatch", "original website"],
] as const)(
  "keeps the restore action and the %s prerequisite after dismissal",
  async (reason, instruction) => {
    const trigger = await compare();
    const refused = () => webStudioRefusalResponse(reason);
    network.answers.push(
      disconnected,
      refused,
      refused,
      failed(403),
      failed(423),
    );
    await confirmRestore(trigger);
    await confirmRestore(trigger);
    const dialog = screen.getByRole("alertdialog");

    const checkAdvice = (message: string | null) => {
      expect(message).toContain("We couldn’t confirm the restore.");
      expect(message).toContain(instruction);
      expect(message).toContain("Restore as a new draft");
      expect(message).not.toMatch(
        /save again|confirm the save|copy your text|discard your changes/i,
      );
    };

    checkAdvice(dialog.textContent);
    fireEvent.click(within(dialog).getByRole("button", { name: "Not now" }));
    await pass(100);
    const notice = screen.getByText(UNCONFIRMED).closest('[role="status"]');
    checkAdvice(notice?.textContent ?? null);
    expect(asksBeforeUnload()).toBe(true);
    await confirmRestore(trigger);
    expect(pageAlerts()).toHaveLength(1);
    checkAdvice(pageAlerts()[0] ?? null);
    await confirmRestore(trigger);
    expect(pageAlerts()).toEqual([
      expect.stringMatching(/^We couldn’t confirm the restore\..*access/),
    ]);
    expect(screen.queryByText(new RegExp(instruction, "i"))).toBeNull();
    expect(asksBeforeUnload()).toBe(true);
    await confirmRestore(trigger);
    expect(sent("loaded-at")).toEqual([OPENED, OPENED, OPENED, OPENED, OPENED]);
    expect(new Set(sent("save-key")).size).toBe(1);
    expectUnconfirmed(false);
  },
);

test("distinguishes two links for equally titled drafts saved in the same second", async () => {
  const version = {
    title: "Earlier",
    schema: "Section schema 1",
    summary: "Changed title, sections",
    cause: "Saved",
    by: "A colleague",
    savedAt: OLDER,
    published: false,
    live: false,
    current: false,
  };

  network.session = (pathname) =>
    pathname.endsWith("/page-history")
      ? Response.json({
          entries: [
            { ...version, id: VERSION },
            { ...version, id: DOC },
          ],
          current: { title: "Today", updatedAt: OPENED },
          selected: null,
          publicationKnown: true,
        })
      : null;

  await openStudioEditor({ versionId: VERSION, versionView: <PageHistory /> });
  expect(screen.getAllByText("Saved by a colleague")).toHaveLength(2);
  expect(screen.getAllByText("Section schema 1")).toHaveLength(2);
  expect(screen.getAllByText("Changed title, sections")).toHaveLength(2);
  const links = screen.getAllByRole("link", { name: /^Compare Earlier/ });
  expect(links).toHaveLength(2);
  expect(links[0]?.textContent).not.toBe(links[1]?.textContent);
  expect(links[0]?.textContent).not.toContain(VERSION);
  expect(links[1]?.textContent).not.toContain(DOC);
});

function columnText(name: string) {
  return screen.getByRole("heading", { name }).closest("section")?.textContent;
}

describe("The changes a restore would make", () => {
  it("looks up the parent titles when only the address part stays the same", async () => {
    const north = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const south = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    let first = true;

    window.fetch = async (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : input,
        window.location.href,
      );

      if (
        url.pathname.endsWith("/pages") &&
        url.searchParams.get("where[site][equals]") === SITE
      ) {
        if (first) {
          first = false;

          return new Response(null, { status: 503 });
        }

        return Response.json({
          docs: [
            { id: north, title: "North" },
            { id: south, title: "South" },
          ],
          hasNextPage: false,
        });
      }

      return await network.fetch(input, init);
    };

    const page = { title: "Camp", slug: "camp", site: SITE };

    await compare(
      OPENED,
      { ...page, parentPage: north },
      { ...page, parentPage: south },
    );
    await pass(100);
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    await pass(200);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Selected version" }),
    );
    const earlier = columnText("Selected version");
    const current = columnText("Current draft");

    expect(earlier).toContain("Below North");
    expect(current).toContain("Below South");
    expect(earlier).toContain("Address part: camp");
    expect(current).not.toContain("/camp");
    expect(document.body.textContent).not.toContain(north);
    expect(document.body.textContent).not.toContain(south);
  });

  it.each([
    [
      "both addresses are known",
      "south",
      "Team (/north/team)",
      "Team (/south/team)",
    ],
    ["one address is missing", "", "Page 1", "Page 2"],
  ])(
    "distinguishes two parents called Team when %s",
    (_, slug, first, second) => {
      const page = { family: "standard", updatedAt: OPENED, parentPage: null };
      const team = { ...page, title: "Team", slug: "team" };

      const text = comparePages(
        { parentPage: DOC },
        { parentPage: VERSION },
        { parentPage: { id: DOC, title: "Team" } },
        [
          { ...page, id: "north", title: "North", slug: "north" },
          { ...page, id: "south", title: "South", slug },
          { ...team, id: DOC, parentPage: "north" },
          { ...team, id: VERSION, parentPage: "south" },
        ],
      );

      expect(text.original).toBe(`Below ${first}`);
      expect(text.current).toBe(`Below ${second}`);
      expect(text.local).toBe(text.original);
      expect(text.hasReferences).toBe(slug === "");
    },
  );

  it("names the parent supplied with an unsaved change", () => {
    const text = comparePages(
      { parentPage: { id: DOC, title: "North" } },
      undefined,
      { parentPage: { id: VERSION, title: "South" } },
    );

    expect(text.original).toBe("Below North");
    expect(text.local).toBe("Below South");
  });

  it.each([
    { fields: { linkType: "custom", url: "/plan" }, destination: "/plan" },
    {
      fields: {
        linkType: "internal",
        doc: { relationTo: "pages", value: DOC },
      },
      destination: "Page 1",
    },
  ])(
    "keeps the link text and destination without the $fields.linkType label",
    ({ fields, destination }) => {
      const link = {
        type: "link",
        children: [{ type: "text", text: "Read our plan" }],
        fields,
      };

      const page = {
        content: {
          root: {
            type: "root",
            children: [{ type: "paragraph", children: [link] }],
          },
        },
      };

      expect(comparePages(page, null).original).toBe(
        `Read our plan ${destination}`,
      );
    },
  );

  it("distinguishes different forms and pictures with identical text, without revealing their IDs", async () => {
    const version = (id: string) => ({
      title: "Same",
      layout: [
        { blockType: "form", form: id },
        {
          blockType: "media-feature",
          media: id,
          mediaCaption: "Same picture caption",
        },
        {
          blockType: "hero",
          backgroundImage: { id, privateNote: "Do not show this" },
        },
      ],
    });

    await compare(OPENED, version(VERSION), version(DOC));
    const earlier = columnText("Selected version");
    const now = columnText("Current draft");
    expect(
      screen.getByText(/Numbers identify items only in this comparison/),
    ).toBeTruthy();
    expect(earlier).toContain("Form 1");
    expect(earlier).toContain("Picture 1");
    expect(earlier).not.toContain("Picture 2");
    expect(now).toContain("Form 2");
    expect(now).toContain("Picture 2");
    expect(now).not.toContain("Picture 1");
    expect(document.body.textContent).not.toContain(VERSION);
    expect(document.body.textContent).not.toContain(DOC);
    expect(document.body.textContent).not.toContain("Do not show this");
  });

  it("shows and copies the name of a section and the address of its video", () => {
    const named = (blockName: string, videoId: string) => ({
      layout: [
        {
          blockType: "rich-text",
          blockName,
          content: {
            root: {
              type: "root",
              children: [
                {
                  type: "video",
                  version: 1,
                  provider: "youtube",
                  videoId,
                  start: 90,
                  disposition: "captions",
                  children: [{ type: "text", version: 1, text: "Our work" }],
                },
              ],
            },
          },
        },
        { blockType: "form", blockName: " ", form: null },
      ],
    });

    const text = comparePages(
      named("How it began", "dQw4w9WgXcQ"),
      named("How we began", "aqz-KE-bpKQ"),
    );

    const begun = (name: string, id: string) =>
      `Section 1 · Rich text · ${name}\nYouTube video: https://www.youtube.com/watch?v=${id}&t=90s\nOur work\nCaptions\n\nSection 2 · Form`;

    expect(text.original).toBe(begun("How it began", "dQw4w9WgXcQ"));
    expect(text.current).toBe(begun("How we began", "aqz-KE-bpKQ"));
    expect(text.copy.original()).toBe(text.original);
    expect(text.hasReferences).toBe(false);
  });

  it("says so when the address of a video can't be read", () => {
    const text = comparePages(
      {
        content: {
          root: {
            type: "root",
            children: [{ type: "video", provider: "other", children: [] }],
          },
        },
      },
      null,
    );

    expect(text.original).toBe("Video without an address");
  });

  it("shows an entire removed section and the switches even when only the settings change", async () => {
    const call = { blockType: "call-to-action", buttonLabel: "Read" };

    await compare(
      OPENED,
      {
        title: "Same",
        legacyContentFallback: true,
        layout: [
          { ...call, openInNewTab: false },
          { blockType: "form", form: VERSION },
        ],
      },
      {
        title: "Same",
        legacyContentFallback: false,
        layout: [{ ...call, openInNewTab: true }],
      },
    );

    const earlier = columnText("Selected version");
    const now = columnText("Current draft");
    expect(earlier).toContain("Section 2 · Form");
    expect(now).not.toContain("Section 2");
    expect(earlier).toContain("Open in a new tab — No");
    expect(now).toContain("Open in a new tab — Yes");
    expect(earlier).toContain("Use body text when there are no sections — Yes");
    expect(now).toContain("Use body text when there are no sections — No");
  });

  it("copies partly formatted words without inserting display markers", async () => {
    const content = {
      root: {
        type: "root",
        children: [
          {
            type: "heading",
            tag: "h2",
            children: [{ type: "text", text: "Welcome" }],
          },
          {
            type: "paragraph",
            indent: 1,
            children: [
              { type: "text", text: "hel" },
              { type: "text", text: "lo", format: 1 },
            ],
          },
          {
            type: "quote",
            children: [{ type: "text", text: "[Bold: literal]" }],
          },
        ],
      },
    };

    await compare(OPENED, { content });
    expect(columnText("Selected version")).toContain("hel[Bold: lo]");
    fireEvent.click(
      screen.getByRole("button", { name: "Copy Selected version" }),
    );
    await pass(50);
    const copy = screen.getByRole("textbox", { name: "Selected version" });

    if (!(copy instanceof HTMLTextAreaElement)) {
      throw new TypeError("Expected copyable text");
    }

    expect(copy.value).toBe("Earlier\n\nWelcome\nhello\n[Bold: literal]");
  });

  it("offers the entire comparison text for keyboard copying when clipboard access fails", async () => {
    await compare(OPENED, { layout: [{ blockType: "form", form: VERSION }] });
    fireEvent.click(
      screen.getByRole("button", { name: "Copy Selected version" }),
    );
    await pass(50);
    const copy = screen.getByRole("textbox", { name: "Selected version" });

    if (!(copy instanceof HTMLTextAreaElement)) {
      throw new TypeError("Expected copyable text");
    }

    expect(copy.readOnly).toBe(true);
    expect(copy).toBe(document.activeElement);
    expect(copy.selectionStart).toBe(0);
    expect(copy.selectionEnd).toBe(copy.value.length);
    expect(copy.value).toContain("Form 1");
    expect(copy.value).not.toContain(VERSION);
  });
});

test("matches the same reference across all three drafts even while the current draft is loading", () => {
  const page = (form: string, media: string) => ({
    layout: [
      { blockType: "form", form },
      { blockType: "gallery", images: [{ media }] },
    ],
    content: {
      root: {
        type: "root",
        children: [{ type: "upload", relationTo: "media", value: media }],
      },
    },
  });

  const base = page(DOC, VERSION);
  const unsaved = page(VERSION, VERSION);
  const pending = comparePages(base, undefined, unsaved);
  const complete = comparePages(base, page(VERSION, DOC), unsaved);
  expect(pending.current).toBeNull();
  expect(complete.original).toBe(pending.original);
  expect(complete.local).toBe(pending.local);
  expect(complete.original).toContain("Form 1");
  expect(complete.current).toContain("Form 2");
  expect(complete.local).toContain("Form 2");
  expect(complete.original?.match(/Picture 1/g)).toHaveLength(2);
  expect(complete.local?.match(/Picture 1/g)).toHaveLength(2);
  expect(complete.current?.match(/Picture 2/g)).toHaveLength(2);
  expect(JSON.stringify(complete)).not.toContain(DOC);
  expect(JSON.stringify(complete)).not.toContain(VERSION);
});

test("records takeover announcements and only open alert dialogs", async () => {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("role", "alertdialog");
  const status = document.createElement("div");
  status.setAttribute("role", "status");
  document.body.append(dialog, status);
  const heard = observeAnnouncements();

  try {
    dialog.textContent = "Hidden confirmation";
    status.textContent = "You can edit this draft now.";
    await Promise.resolve();
    dialog.open = true;
    dialog.textContent = "Visible confirmation";
    await Promise.resolve();
    expect(heard.messages).toEqual([
      "You can edit this draft now.",
      "Visible confirmation",
    ]);
  } finally {
    heard.disconnect();
    dialog.remove();
    status.remove();
  }
});

test("offers comparison as soon as a save is refused as locked", async () => {
  await openStudioEditor();
  network.answers.push(failed(423));
  type("title", "Before the refusal");
  await pass(3500);
  expect(network.saves).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Compare changes" })).toBeTruthy();
  expect(state().autosave[0]).toBe("Stopped");
});

function menuAnswers(version = VERSION, updatedAt = OPENED) {
  network.session = (pathname) =>
    pathname.endsWith("/menu-history")
      ? Response.json({
          entries: [
            {
              id: version,
              title: "Old menu",
              cause: "Saved",
              by: "You",
              savedAt: OLDER,
              published: true,
              live: true,
              current: false,
            },
          ],
          current: {
            label: "Menu today",
            updatedAt,
            items: [{ label: "Home", sitePath: "/" }],
          },
          selected: {
            label: "Old menu",
            items: [
              {
                kind: "group",
                label: "Learn",
                links: [
                  {
                    label: "About",
                    href: "https://harbor.example/about",
                    openInNewTab: true,
                  },
                ],
              },
            ],
          },
          publicationKnown: true,
        })
      : null;
}

async function chooseMenuVersion() {
  fireEvent.click(screen.getByRole("button", { name: "Menu history" }));
  await pass(100);
  fireEvent.click(screen.getByRole("button", { name: /^Compare Old menu/ }));
  await pass(100);

  return within(screen.getByRole("dialog", { name: "Compare versions" }));
}

async function openMenuVersion() {
  menuAnswers();
  await openStudioEditor({ collection: "navigation" });

  return await chooseMenuVersion();
}

async function restoreMenu() {
  fireEvent.click(
    screen.getByRole("button", { name: "Restore as a new draft" }),
  );
  await pass(100);
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await pass(300);
}

async function closeMenuHistory() {
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await pass(150);
}

test("explains a newer save and offers recovery inside the menu comparison", async () => {
  const dialog = await openMenuVersion();
  network.answers.push(
    failed(409, {
      errors: [
        { message: "Newer", data: { ...stale, collection: "navigation" } },
      ],
    }),
  );
  await restoreMenu();
  expect(dialog.getByRole("alert").textContent).toContain("newer version");
  expect(dialog.getByRole("button", { name: "Reload" })).toBeTruthy();
  expect(dialog.queryByText(/Finish editing/)).toBeNull();
  expect.soft(dialog.queryByText(/your changes/i)).toBeNull();
  await closeMenuHistory();
  expect(pageAlerts()).toEqual([expect.stringContaining("newer version")]);
  expect(
    screen.queryByText(/your changes are not being saved|your last change/i),
  ).toBeNull();
});

const movedMenu = failed(409, {
  errors: [
    {
      message: "Editing moved",
      data: {
        ...stale,
        collection: "navigation",
        code: "editing_moved",
        savedAt: OPENED,
      },
    },
  ],
});

async function expectMenuBlocked(reason: RegExp) {
  fireEvent.click(screen.getByRole("button", { name: "Menu history" }));
  await pass(100);
  const dialog = screen.getByRole("dialog", { name: "Menu history" });
  expect(dialog.textContent).toMatch(reason);
  expect(within(dialog).queryByRole("alert")).toBeNull();
  fireEvent.click(
    within(dialog).getByRole("button", { name: /^Compare Old menu/ }),
  );
  await pass(100);
  expect(
    screen
      .getByRole("button", { name: "Restore as a new draft" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
}

test("explains why menu restore waits for unsaved changes", async () => {
  menuAnswers();
  await openStudioEditor({ collection: "navigation" });
  type("label", "My menu");
  await expectMenuBlocked(/unsaved changes/i);
  expect(network.saves).toHaveLength(0);
});

test.each([true, false])(
  "keeps words typed during a held restore with a queued save %s",
  async (queue) => {
    await openMenuVersion();
    const gate = held();
    network.answers.push(
      gate.answer,
      failed(409, {
        errors: [
          { message: "Changed", data: { ...stale, collection: "navigation" } },
        ],
      }),
    );
    await restoreMenu();
    await closeMenuHistory();
    type("label", "Still typing here");
    await pass(100);

    if (queue) {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await pass(150);
    }

    gate.release(saved);
    await pass(400);

    expect(sent("loaded-at")).toEqual(queue ? [OPENED, OPENED] : [OPENED]);
    expect(
      screen
        .getAllByRole("alert")
        .map((alert) => alert.textContent)
        .join(" "),
    ).toMatch(
      queue
        ? /saved somewhere else/i
        : /restored as a draft.*unsaved changes are still here/i,
    );
    expect(field("label").value).toBe("Still typing here");
    expect(asksBeforeUnload()).toBe(true);
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Compare changes" }));
    await pass(150);
    expect(columnText("Your unsaved work")).toContain("Still typing here");
  },
);

test.each([
  [400, "can no longer be restored"],
  [404, "version is no longer available"],
  [423, "Someone else was editing this menu"],
] as const)(
  "keeps refusal %i readable when menu history closed before the answer",
  async (status, message) => {
    await openMenuVersion();
    const gate = held();
    network.answers.push(gate.answer);
    await restoreMenu();
    await closeMenuHistory();
    gate.release(failed(status));
    await pass(200);
    expect(screen.getByText(new RegExp(message)).getAttribute("role")).toBe(
      "alert",
    );
    expect(screen.getByText(new RegExp(message)).textContent).toContain(
      "“Old menu”",
    );
    fireEvent.click(screen.getByRole("button", { name: "Menu history" }));
    await pass(100);
    expect(within(screen.getByRole("dialog")).queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Compare Old menu/ }));
    await pass(100);
    expect(
      within(screen.getByRole("dialog")).getByRole("alert").textContent,
    ).toContain(message);
    await closeMenuHistory();
    expect(screen.queryByText(new RegExp(message))).toBeNull();
  },
);

function twoMenuVersions() {
  menuAnswers();
  const history = network.session;
  network.session = (path, headers) => {
    if (!path.endsWith("/menu-history")) {
      return history(path, headers);
    }

    const another = network.historyRequests.at(-1)?.get("version") === DOC;

    const row = {
      by: null,
      savedAt: OLDER,
      cause: "Saved",
      published: false,
      live: false,
      current: false,
    };

    return Response.json({
      entries: [
        { ...row, id: VERSION, title: "Old menu" },
        { ...row, id: DOC, title: "Winter menu" },
      ],
      current: { updatedAt: OPENED },
      selected: { label: another ? "Winter menu" : "Old menu" },
      publicationKnown: true,
    });
  };
}

test.each([400, 404, 423, 500])(
  "keeps the unseen answer %i when closing a different comparison",
  async (status) => {
    twoMenuVersions();
    await openStudioEditor({ collection: "navigation" });
    const dialog = await chooseMenuVersion();
    const gate = held();
    network.answers.push(gate.answer);
    await restoreMenu();
    fireEvent.click(dialog.getByRole("button", { name: "All versions" }));
    await pass(100);
    fireEvent.click(
      dialog.getByRole("button", { name: /^Compare Winter menu/ }),
    );
    await pass(150);
    gate.release(failed(status));
    await pass(150);
    expect(dialog.queryByRole("alert")).toBeNull();
    await closeMenuHistory();
    expect(pageAlerts()).toEqual([expect.stringContaining("Old menu")]);
    const again = await chooseMenuVersion();
    expect(again.getByRole("alert")).toBeTruthy();
    await closeMenuHistory();
    expect(pageAlerts()).toEqual([]);
  },
);

test.each([400, 404])(
  "refusal %i remains beside the restore action for its own version only",
  async (status) => {
    twoMenuVersions();
    await openStudioEditor({ collection: "navigation" });
    const dialog = await chooseMenuVersion();
    network.answers.push(failed(status));
    await restoreMenu();

    const restoreAction = dialog.getByRole("button", {
      name: "Restore as a new draft",
    });

    expect
      .soft(dialog.getByRole("alert").previousElementSibling)
      .toBe(restoreAction);
    fireEvent.click(dialog.getByRole("button", { name: "All versions" }));
    await pass(150);
    expect.soft(dialog.queryByRole("alert")).toBeNull();
    fireEvent.click(
      dialog.getByRole("button", { name: /^Compare Winter menu/ }),
    );
    await pass(150);
    expect(dialog.queryByRole("alert")).toBeNull();
    expect(network.historyRequests.at(-1)?.get("version")).toBe(DOC);
  },
);

async function leaveDuringRestore(typing = false) {
  menuAnswers();
  const editor = await openStudioEditor({ collection: "navigation" });
  await chooseMenuVersion();
  const gate = held();
  network.answers.push(gate.answer);
  await restoreMenu();
  await closeMenuHistory();

  if (typing) {
    type("label", "Writing before I left");
    await pass(500);
  }

  await editor.leave();

  return { editor, gate };
}

test.each([
  [400, "can no longer be restored"],
  [404, "version is no longer available"],
  [423, "Someone else was editing this menu"],
  [409, "You were editing this menu in another tab"],
] as const)(
  "reports a refused restore %i on returning to a menu",
  async (status, reason) => {
    const { editor, gate } = await leaveDuringRestore();
    gate.release(status === 409 ? movedMenu : failed(status));
    await pass(200);
    await editor.returnTo();
    await pass(200);
    expect(pageAlerts()).toEqual([expect.stringContaining(reason)]);
    expect(pageAlerts()[0]).toContain("Old menu");
    expect(asksBeforeUnload()).toBe(false);
    expect(network.saves).toHaveLength(1);
  },
);

test.each([400, 404, 423])(
  "keeps refusal %i once when another editor has saved by the time of return",
  async (status) => {
    const { editor, gate } = await leaveDuringRestore();
    gate.release(failed(status));
    await pass(200);

    const newer = {
      updatedAt: NEWER,
      values: { label: "Another editor's menu" },
    };

    await editor.returnTo(newer);
    await pass(200);
    expect(field("label").value).toBe("Another editor's menu");
    expect(pageAlerts()).toEqual([expect.stringContaining("Old menu")]);
    await chooseMenuVersion();
    await closeMenuHistory();
    await editor.leave();
    await editor.returnTo(newer);
    await pass(150);
    expect(pageAlerts()).toEqual([]);
  },
);

const staleMenu = failed(409, {
  errors: [
    { message: "Changed", data: { ...stale, collection: "navigation" } },
  ],
});

async function expectRestoreAvailable() {
  expect(pageAlerts().join(" ")).toContain("“Old menu” wasn’t restored.");
  expect(pageAlerts().join(" ")).not.toMatch(/reload before restoring/i);
  expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();

  const dialog = await chooseMenuVersion();

  expect(dialog.queryByText(/reload before restoring/i)).toBeNull();
  expect(
    dialog
      .getByRole("button", { name: "Restore as a new draft" })
      .getAttribute("aria-disabled"),
  ).not.toBe("true");
  await closeMenuHistory();
  expect(screen.queryByText(/wasn’t restored/)).toBeNull();
}

test.each(["on return", "before the refusal", "after the refusal"])(
  "retires reload advice when newer menu data arrives %s",
  async (when) => {
    menuAnswers();
    const editor = await openStudioEditor({ collection: "navigation" });
    await chooseMenuVersion();
    const gate = held();
    network.answers.push(gate.answer);
    await restoreMenu();
    await closeMenuHistory();

    const newer = { updatedAt: NEWER, values: { label: "Revised menu" } };
    menuAnswers(VERSION, NEWER);

    if (when === "on return") {
      await editor.leave();
    } else if (when === "before the refusal") {
      await editor.pageDataArrives(newer);
    }

    gate.release(staleMenu);
    await pass(200);

    expect(pageAlerts().join(" ").includes("Reload before restoring")).toBe(
      when === "after the refusal",
    );

    if (when === "on return") {
      await editor.returnTo(newer);
    } else if (when === "after the refusal") {
      await editor.pageDataArrives(newer);
    }

    await pass(200);
    expect(field("label").value).toBe("Revised menu");
    await expectRestoreAvailable();
  },
);

describe("menu history while somebody else edits the menu", () => {
  const others = [
    ["another person", RIVER, "Someone else was editing this menu."],
    ["my other tab", ME, "You were editing this menu in another tab."],
  ] as const;

  const refusal = (reason: string) => `“Old menu” wasn’t restored. ${reason}`;
  const button = (name: string) => screen.getByRole("button", { name });
  const notice = () => screen.queryByRole("group", { name: /editing this/ });

  const edits = (person: typeof ME) =>
    editing.somebody(person, "navigation", DOC);

  beforeEach(() => {
    editing = startEditingServer(ME);
    editing.store("navigation", DOC, { label: "The label" }, OPENED);
    formStateServer.editing = editing;
    network.otherwise = async (request) =>
      (await editing.answer(request)) ?? (await saved(request));
    menuAnswers();
  });

  it.each(others)("offers no restore while %s holds it", async (_who, by) => {
    edits(by).types();
    await openStudioEditor({ collection: "navigation" });
    await expectMenuBlocked(/You can only read this menu right now/);
    expect(network.saves).toEqual([]);
  });

  it.each(others)(
    "says in the window that %s came first, and offers the takeover behind it",
    async (_who, by, reason) => {
      await openStudioEditor({ collection: "navigation" });
      const dialog = await chooseMenuVersion();
      edits(by).types();
      await restoreMenu();
      expect(pageAlerts()).toEqual([reason]);
      expect(dialog.queryByRole("button", { name: "Reload" })).toBeNull();
      expect(network.saves).toHaveLength(1);
      await closeMenuHistory();
      expect(button("Take over editing")).toBeTruthy();
      expect(pageAlerts()).toEqual([]);
    },
  );

  it.each([
    ["still edits", others[0], (): void => undefined],
    ["has left", others[0], () => edits(RIVER).leaves()],
    ["ran out of time", others[0], () => editing.runsOut("navigation", DOC)],
    ["is my own tab", others[1], (): void => undefined],
  ] as const)(
    "keeps a refusal that came while I was away when the other one %s",
    async (_now, [, by, reason], then) => {
      const { editor, gate } = await leaveDuringRestore();
      editing.somebody(by, "navigation", DOC, "over-there").types();
      gate.release(network.otherwise);
      await pass(200);
      then();
      editor.arrives({
        beside: { collection: "navigation", id: VERSION },
        isLeft: true,
      });
      await pass(1500);
      expect(pageAlerts()).toEqual([]);
      editor.arrives({ beside: undefined });
      await editor.returnTo();
      await pass(1500);
      expect(pageAlerts()).toEqual([refusal(reason)]);

      const dialog = await chooseMenuVersion();
      expect(dialog.getByRole("alert").textContent).toBe(reason);
      await closeMenuHistory();
      await editor.leave();
      await editor.returnTo();
      await pass(1500);
      expect(pageAlerts()).toEqual([]);
      expect(network.saves).toHaveLength(1);
    },
  );

  it.each([false, true])(
    "keeps the words I typed during a refused restore with a return %s",
    async (away) => {
      const { editor, gate } = await leaveDuringRestore(true);

      if (!away) {
        await editor.returnTo();
      }

      expect(edits(ME).takesOver().ok).toBe(true);
      gate.release(network.otherwise);
      await pass(200);

      if (away) {
        await editor.returnTo();
      }

      await pass(1500);
      expect(field("label").value).toBe("Writing before I left");
      expect(pageAlerts()).toEqual([refusal(others[1][2])]);
      expect(notice()?.textContent).toContain("Your unsaved changes are still");
      expect(asksBeforeUnload()).toBe(true);
      fireEvent.click(button("Compare changes"));
      await pass(150);
      expect(columnText("Your unsaved work")).toContain(
        "Writing before I left",
      );
    },
  );

  it.each(others)("restores once I took over from %s", async (_who, by) => {
    const { editor, gate } = await leaveDuringRestore();
    edits(by).types();
    gate.release(network.otherwise);
    await pass(200);
    await editor.returnTo();
    await pass(1500);
    fireEvent.click(button("Take over editing"));
    await pass(1500);
    expect(notice()).toBeNull();
    await expectRestoreAvailable();
    await chooseMenuVersion();
    const reload = vi.fn<() => void>();
    vi.stubGlobal(
      "location",
      Object.assign(new URL(window.location.href), { reload }),
    );
    await restoreMenu();
    expect(
      network.saves.at(-1)?.headers.get("x-asym-web-studio-lock-generation"),
    ).toBe("1");
    expect(editing.read("navigation", DOC).updatedAt).not.toBe(OPENED);
    expect(reload).toHaveBeenCalledOnce();
    expect(pageAlerts()).toEqual([]);
  });
});

describe("my own turn while I look at the history of a page", () => {
  const EDITOR = `/web-studio/collections/pages/${DOC}`;

  const goTo = (address: string) =>
    window.history.replaceState(null, "", address);

  const holder = () => editing.holder("pages", DOC);

  beforeEach(() => {
    editing = startEditingServer(ME);
    editing.store("pages", DOC, { title: "The title" }, OPENED);
    formStateServer.editing = editing;
    network.otherwise = async (request) =>
      (await editing.answer(request)) ?? (await saved(request));
  });

  async function openHistory(editor: StudioEditor) {
    const { updatedAt } = editing.read("pages", DOC);
    historyAnswers(updatedAt);
    goTo(`${EDITOR}/versions/${VERSION}`);
    editor.arrives({
      pageData: { updatedAt },
      versionId: VERSION,
      versionView: <PageHistory />,
    });
    await pass(1000);
  }

  async function openHistoryAfterTyping() {
    const editor = await openStudioEditor();
    type("title", "My words");
    await pass(4000);
    await openHistory(editor);
    expect(holder()).toEqual(ME);

    return editor;
  }

  const watchOpening = () => {
    const replace = vi.fn(holder);
    vi.stubGlobal(
      "location",
      Object.assign(new URL(window.location.href), { replace }),
    );

    return replace;
  };

  const closesTab = () =>
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: false }),
    );

  const releases = () =>
    editing.requests.filter(({ url }) => url.includes(LOCKS_PATH));

  const neverHearsWhoEdits = () => {
    for (let look = 0; look < 9; look += 1) {
      editing.meet("GET", EDITING_PATH, never);
    }
  };

  it("gives the page back before the restored draft opens", async () => {
    await openHistoryAfterTyping();
    const opens = watchOpening();
    await confirmRestore(restoreButton());
    expect(opens).toHaveBeenCalledExactlyOnceWith(EDITOR);
    expect(opens).toHaveReturnedWith(undefined);
  });

  it("opens the restored draft also when giving the page back gets no answer", async () => {
    await openHistoryAfterTyping();
    const opens = watchOpening();
    editing.meet("DELETE", LOCKS_PATH, never);
    await confirmRestore(restoreButton());
    expect(opens).not.toHaveBeenCalled();
    await pass(10_000);
    expect(opens).toHaveBeenCalledExactlyOnceWith(EDITOR);
  });

  it("leaves me where I went while the page was being given back", async () => {
    const editor = await openHistoryAfterTyping();
    const opens = watchOpening();
    editing.meet("DELETE", LOCKS_PATH, async (serve) => {
      await wait(2000);

      return serve();
    });
    await confirmRestore(restoreButton());
    Object.assign(window.location, {
      pathname: "/web-studio/collections/media",
    });
    await editor.leave();
    await pass(10_000);
    expect(opens).not.toHaveBeenCalled();
    expect(holder()).toBeUndefined();
  });

  it("leaves me where I went while the restore was still on its way", async () => {
    const editor = await openHistoryAfterTyping();
    const opens = watchOpening();
    const gate = held();
    network.answers.push(gate.answer);
    await confirmRestore(restoreButton());
    Object.assign(window.location, {
      pathname: "/web-studio/collections/media",
    });
    await editor.leave();
    gate.release(saved);
    await pass(10_000);
    expect(opens).not.toHaveBeenCalled();
    expect(releases()).toHaveLength(1);
    expect(holder()).toBeUndefined();
  });

  it("gives the page back only once when the restored draft opens", async () => {
    await openHistoryAfterTyping();
    const opens = watchOpening();
    await confirmRestore(restoreButton());
    expect(opens).toHaveBeenCalledOnce();
    closesTab();
    await pass(100);
    expect(releases()).toHaveLength(1);
  });

  it("gives the page back with the page load when the first try failed", async () => {
    await openHistoryAfterTyping();
    const opens = watchOpening();
    editing.meet("DELETE", LOCKS_PATH, () => new Response("", { status: 503 }));
    await confirmRestore(restoreButton());
    expect(opens).toHaveReturnedWith(ME);
    closesTab();
    await pass(100);
    expect(holder()).toBeUndefined();
  });

  it.each([
    ["leave", closesTab],
    ["restore", () => confirmRestore(restoreButton())],
  ])(
    "gives the page back when I %s, also if no answer said that I have it",
    async (_what, goOn) => {
      const editor = await openStudioEditor();
      await pass(1000);
      neverHearsWhoEdits();
      type("title", "My words");
      await pass(4000);
      await openHistory(editor);
      expect(holder()).toEqual(ME);
      watchOpening();
      await goOn();
      await pass(100);
      expect(holder()).toBeUndefined();
    },
  );

  it("gives the page back when I close or reload the history", async () => {
    await openHistoryAfterTyping();
    closesTab();
    await pass(100);
    expect(holder()).toBeUndefined();
  });

  it("gives the page back when I go from the history to another place", async () => {
    const editor = await openHistoryAfterTyping();
    goTo("/web-studio/collections/media");
    await editor.leave();
    await pass(100);
    expect(holder()).toBeUndefined();
  });

  it("keeps the page when I go back to its editor, and gives it back when I leave from there", async () => {
    const editor = await openHistoryAfterTyping();
    goTo(EDITOR);
    editor.arrives({ versionId: undefined, versionView: undefined });
    await pass(1000);
    expect(holder()).toEqual(ME);
    goTo("/web-studio/collections/media");
    await editor.leave();
    await pass(100);
    expect(holder()).toBeUndefined();
  });

  it("leaves the page to my other tab", async () => {
    editing.somebody(ME, "pages", DOC).types();
    const editor = await openStudioEditor();
    await openHistory(editor);
    goTo("/web-studio/collections/media");
    await editor.leave();
    await pass(100);
    expect(holder()).toEqual(ME);
  });
});

test("drops the lost restore warning when the next save confirms the restore", async () => {
  await openMenuVersion();
  const gate = held();
  network.answers.push(gate.answer, saved);
  await restoreMenu();
  await closeMenuHistory();
  gate.release(disconnected);
  await pass(200);
  expect(screen.getByText(UNCONFIRMED)).toBeTruthy();
  type("label", "My new label");
  await pass(100);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(300);
  expect(network.saves.map(({ body }) => body.restoreVersion)).toEqual([
    VERSION,
    VERSION,
  ]);
  expect(pageAlerts().join(" ")).toMatch(/saved somewhere else/i);
  expect(field("label").value).toBe("My new label");
  expect(screen.queryByText(UNCONFIRMED)).toBeNull();
});

test("shows one newer menu notice after both restore and save are refused", async () => {
  await openMenuVersion();
  network.answers.push(staleMenu, staleMenu);
  await restoreMenu();
  await closeMenuHistory();
  type("label", "My new label");
  await pass(100);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(300);
  const dialog = await chooseMenuVersion();

  expect(dialog.getByRole("button", { name: "Compare changes" })).toBeTruthy();
  expect(
    dialog.getAllByText(/A newer version of this menu was saved/),
  ).toHaveLength(1);
  expect(dialog.getAllByRole("button", { name: "Reload" })).toHaveLength(1);
});

test.each([false, true])(
  "keeps typing available to compare and asks before reloading after a newer save with a return %s",
  async (away) => {
    menuAnswers();
    const editor = await openStudioEditor({ collection: "navigation" });
    await chooseMenuVersion();
    const gate = held();
    network.answers.push(gate.answer);
    await restoreMenu();
    await closeMenuHistory();
    type("label", "Words during restore");
    await pass(100);

    if (away) {
      await editor.leave();
    }

    gate.release(staleMenu);
    await pass(200);

    if (away) {
      await editor.returnTo();
      await pass(200);
    }

    expect(field("label").value).toBe("Words during restore");
    expect(pageAlerts().join(" ")).toMatch(/copy anything you want to keep/i);
    expect(asksBeforeUnload()).toBe(true);
    const reload = vi.fn<() => boolean>(() => asksBeforeUnload());
    vi.stubGlobal(
      "location",
      Object.assign(new URL(window.location.href), { reload }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveReturnedWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Compare changes" }));
    await pass(150);
    expect(columnText("Your unsaved work")).toContain("Words during restore");
  },
);

test("names the restored draft instead of advising a stale save in menu history", async () => {
  await openMenuVersion();
  const gate = held();
  network.answers.push(gate.answer);
  await restoreMenu();
  await closeMenuHistory();
  type("label", "Words to compare");
  await pass(100);
  gate.release(saved);
  await pass(150);
  const dialog = await chooseMenuVersion();
  expect(dialog.queryByText(/save your unsaved changes/i)).toBeNull();
  expect(dialog.getByRole("alert").textContent).toContain(
    "restored as a draft",
  );
  expect(dialog.getByRole("button", { name: "Reload" })).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Compare changes" })).toBeTruthy();
});

test.each([false, true])(
  "shows a restored draft on return from another view with newer typing %s",
  async (typing) => {
    const { editor, gate } = await leaveDuringRestore(typing);
    const reload = vi.fn<() => void>();
    vi.stubGlobal(
      "location",
      Object.assign(new URL(window.location.href), { reload }),
    );
    gate.release(saved);
    await pass(200);
    expect(reload).not.toHaveBeenCalled();
    await editor.returnTo();
    await pass(250);

    expect(reload).toHaveBeenCalledTimes(typing ? 0 : 1);

    if (!typing) {
      return;
    }

    expect(pageAlerts()).toEqual([
      expect.stringContaining("restored as a draft"),
    ]);
    expect(field("label").value).toBe("Writing before I left");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Compare changes" }));
    await pass(150);
    expect(columnText("Your unsaved work")).toContain("Writing before I left");
  },
);

test("returns to the original saved status when the server refuses both restores", async () => {
  await openMenuVersion();
  network.answers.push(disconnected, failed(423), failed(423));
  await restoreMenu();
  await closeMenuHistory();
  menuAnswers(DOC);
  const dialog = await chooseMenuVersion();
  await restoreMenu();
  expect(dialog.getByRole("alert").textContent).toContain(
    "Someone else was editing",
  );
  expect(network.saves.map(({ body }) => body.restoreVersion)).toEqual([
    VERSION,
    VERSION,
    DOC,
  ]);
  await closeMenuHistory();
  expect(state().badge).toBe("Saved");
  expect(screen.queryByText(/check your connection/i)).toBeNull();
});

test.each([404, 400, 423])(
  "does not blame unsent text for a restore repeat refused while away with %i",
  async (status) => {
    menuAnswers();
    const editor = await openStudioEditor({ collection: "navigation" });
    await chooseMenuVersion();
    const gate = held();
    network.answers.push(disconnected, gate.answer);
    await restoreMenu();
    await closeMenuHistory();
    type("label", "Keep this menu");
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(150);
    await editor.leave();
    gate.release(failed(status, undefined, CHECKED));
    await pass(150);
    await editor.returnTo();
    await pass(150);
    expect(network.saves).toHaveLength(2);
    expect(field("label").value).toBe("Keep this menu");
    expect(
      screen.queryByText(
        /Your latest changes are not saved|Someone else was editing|check your connection/i,
      ),
    ).toBeNull();
    expect(readSaveStatus(loadedSaveKey("navigation", DOC))?.outcome.kind).toBe(
      "none",
    );
    expect(asksBeforeUnload()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(250);
    expect(network.saves[2]?.body).toMatchObject({ label: "Keep this menu" });
  },
);

test("explains a lost restore inside the menu history window", async () => {
  const dialog = await openMenuVersion();
  network.answers.push(disconnected);
  await restoreMenu();
  expect(dialog.getByRole("alert").textContent).toContain(
    "couldn’t confirm the restore",
  );
});

test("resolves an unconfirmed menu restore before accepting more edits", async () => {
  await openMenuVersion();
  network.answers.push(disconnected);
  await restoreMenu();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await pass(150);
  type("label", "An unsent menu");
  await pass(100);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(350);
  expect(sent("loaded-at")).toEqual([OPENED, OPENED]);
  expect(new Set(sent("save-key")).size).toBe(1);
  expect(network.saves[1]?.bytes).toBe(network.saves[0]?.bytes);
  expect(field("label").value).toBe("An unsent menu");
  expect(screen.getByRole("button", { name: "Compare changes" })).toBeTruthy();
});

test.each([
  [408, "“Old menu” wasn’t restored. The server is busy."],
  [425, "“Old menu” wasn’t restored. The server is busy."],
  [429, "“Old menu” wasn’t restored. The server is busy."],
  [503, "“Old menu” — We couldn’t confirm the restore. The server is busy."],
])(
  "says at the closed trigger what restore status %i means",
  async (status, words) => {
    await openMenuVersion();
    const gate = held();
    network.answers.push(gate.answer);
    await restoreMenu();
    await closeMenuHistory();
    gate.release(failed(status));
    await pass(150);
    expect(screen.getByText(/Old menu/).textContent).toContain(words);
  },
);

test.each([400, 404, 423])(
  "keeps an unanswered restore open when its repeat gets %i without a check",
  async (status) => {
    await openMenuVersion();
    network.answers.push(disconnected, failed(status, undefined, {}));
    await restoreMenu();
    await closeMenuHistory();
    type("label", "New menu label");
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(350);
    expect(network.saves).toHaveLength(2);
    expect(network.saves[1]?.bytes).toBe(network.saves[0]?.bytes);
    expect(field("label").value).toBe("New menu label");
    expect(asksBeforeUnload()).toBe(true);
  },
);

test("clears a late restore refusal only when the next menu save succeeds", async () => {
  await openMenuVersion();
  const refusing = held();
  const saving = held();
  network.answers.push(refusing.answer, saving.answer);
  await restoreMenu();
  await closeMenuHistory();
  refusing.release(failed(423));
  await pass(150);
  type("label", "Updated after refusal");
  await pass(100);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(100);
  expect(screen.getByText(/Someone else was editing this menu/)).toBeTruthy();
  saving.release(saved);
  await pass(250);
  expect(state().badge).toBe("Saved");
  expect(screen.queryByText(/Someone else was editing this menu/)).toBeNull();
});

test.each([400, 404, 423])(
  "sends the new menu after an earlier restore is refused with %i",
  async (status) => {
    await openMenuVersion();
    network.answers.push(disconnected, failed(status, undefined, CHECKED));
    await restoreMenu();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await pass(150);
    type("label", "New menu label");
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(350);
    expect(network.saves).toHaveLength(3);
    expect(network.saves[1]?.bytes).toBe(network.saves[0]?.bytes);
    expect(network.saves[2]?.body).toMatchObject({ label: "New menu label" });
    expect(new Set(sent("save-key")).size).toBe(2);
  },
);

test.each([
  [400, "Link 1.1 “About”"],
  [404, "version is no longer available"],
  [423, "Someone else was editing this menu"],
] as const)(
  "explains restore refusal %i without changing the open menu status",
  async (status, reason) => {
    const dialog = await openMenuVersion();
    const key = loadedSaveKey("navigation", DOC);
    const before = readSaveStatus(key)?.outcome;
    network.answers.push(
      failed(status, {
        errors: [
          {
            message: "Invalid",
            data: {
              errors: [
                {
                  path: "items.0.links.0.page",
                  message: "Choose an available page.",
                },
              ],
            },
          },
        ],
      }),
    );
    await restoreMenu();
    const alert = dialog.getByRole("alert");
    expect(alert.textContent).toContain(reason);
    expect(readSaveStatus(key)?.outcome).toEqual(before);
    expect(readSaveStatus(key)?.inFlight.size).toBe(0);
  },
);

async function compareMenuPages(
  firstList?: Promise<Response>,
  next: Promise<Response>[] = [],
  unsaved = false,
) {
  const answers = firstList ? [firstList, ...next] : next;
  window.fetch = async (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      window.location.href,
    );

    if (
      url.pathname.endsWith("/pages") &&
      url.searchParams.get("where[site][equals]") === SITE
    ) {
      const answer = answers.shift();

      if (answer) {
        return await answer;
      }

      return Response.json({
        docs: [
          { id: DOC, slug: "team", title: "Our team" },
          {
            id: VERSION,
            slug: "contact",
            parentPage: DOC,
            title: "Write to us",
          },
        ],
        hasNextPage: false,
      });
    }

    return await network.fetch(input, init);
  };

  network.session = (pathname) =>
    pathname.endsWith("/menu-history")
      ? Response.json({
          entries: [
            {
              id: VERSION,
              title: "Old menu",
              cause: "Saved",
              by: "You",
              savedAt: OLDER,
              published: false,
              live: false,
              current: false,
            },
          ],
          current: {
            site: SITE,
            label: "Menu today",
            updatedAt: OPENED,
            items: [{ label: "Meet us", page: VERSION }],
          },
          selected: {
            label: "Old menu",
            items: [
              {
                kind: "group",
                label: "People",
                links: [
                  { label: "Meet us", page: DOC },
                  { label: "Contact", page: VERSION },
                  { label: "Former page", page: PERSON },
                ],
              },
            ],
          },
          publicationKnown: true,
        })
      : null;
  await openStudioEditor({ collection: "navigation" });

  if (unsaved) {
    type("label", "Unsaved menu");
    await pass(100);
    act(() =>
      refuseLoadedSave(loadedSaveKey("navigation", DOC), {
        ...stale,
        collection: "navigation",
      }),
    );
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: "Compare changes" }));
  } else {
    fireEvent.click(screen.getByRole("button", { name: "Menu history" }));
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: /^Compare Old menu/ }));
  }

  await pass(200);
}

test.each([true, false])(
  "keeps focus while retrying page details in a menu comparison with unsaved changes %s",
  async (unsaved) => {
    const first = Promise.withResolvers<Response>();
    const second = Promise.withResolvers<Response>();
    await compareMenuPages(first.promise, [second.promise], unsaved);
    expect(columnText("Current draft")).toContain("Loading page details");
    first.resolve(new Response(null, { status: 503 }));
    await pass(150);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("alert").textContent).toContain("list of pages");
    const button = dialog.getByRole("button", { name: "Try again" });
    button.focus();
    fireEvent.click(button);
    await pass(100);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(dialog.queryByRole("alert")).toBeNull();
    fireEvent.click(button);
    second.resolve(new Response(null, { status: 503 }));
    await pass(150);
    expect(dialog.getByRole("alert").textContent).toContain("list of pages");
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    await pass(1400);
    expect(columnText("Current draft")).toContain(
      "Write to us (/team/contact)",
    );
    expect(document.activeElement).toBe(
      dialog.getByRole("heading", {
        name: unsaved ? "Started from" : "Selected version",
      }),
    );
    expect(
      document.querySelector('[data-ui-sdk-announcer=""]')?.textContent,
    ).toContain("Page details loaded");
  },
);

test("keeps the names and one retry while refreshing cached page details", async () => {
  const heldList = Promise.withResolvers<Response>();
  await compareMenuPages(
    Promise.resolve(
      Response.json({
        docs: [{ id: VERSION, title: "Old team", slug: "team" }],
      }),
    ),
    [Promise.resolve(new Response(null, { status: 503 })), heldList.promise],
  );
  window.dispatchEvent(new Event("offline"));
  window.dispatchEvent(new Event("online"));
  await pass(300);
  const dialog = within(screen.getByRole("dialog"));
  expect(columnText("Current draft")).toContain("Old team");
  expect(dialog.getByRole("alert").textContent).toContain("out of date");
  const button = dialog.getByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);
  await pass(100);
  fireEvent.click(button);
  await pass(100);
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(columnText("Current draft")).toContain("Old team");
  const copy = dialog.getByRole("button", { name: "Copy Current draft" });
  copy.focus();
  heldList.resolve(
    Response.json({ docs: [{ id: VERSION, title: "New team", slug: "team" }] }),
  );
  await pass(200);
  expect(document.activeElement).toBe(copy);
  expect(columnText("Current draft")).toContain("New team");
});

test("shows loading while menu page destinations are pending", async () => {
  const pending = Promise.withResolvers<Response>();
  await compareMenuPages(pending.promise);
  expect(columnText("Selected version")).toContain("Loading");
  expect(columnText("Current draft")).toContain("Loading");
  expect(screen.queryByText("This text is unavailable.")).toBeNull();
  pending.resolve(Response.json({ docs: [] }));
  await pass(100);
});

test("distinguishes equal page titles without addresses in a menu", async () => {
  await compareMenuPages(
    Promise.resolve(
      Response.json({
        docs: [
          { id: DOC, title: "Team" },
          { id: VERSION, title: "Team" },
        ],
      }),
    ),
  );
  expect(columnText("Selected version")).toContain(
    "Meet us · Team (Page 1, address unavailable)",
  );
  expect(columnText("Current draft")).toContain(
    "Meet us · Team (Page 2, address unavailable)",
  );
});

test("keeps menu link numbers but drops copy feedback after page details change", async () => {
  await compareMenuPages(Promise.resolve(new Response(null, { status: 503 })));

  const writeText = vi
    .fn<(text: string) => Promise<void>>()
    .mockResolvedValue(undefined);

  vi.stubGlobal("navigator", { clipboard: { writeText } });
  fireEvent.click(
    screen.getByRole("button", { name: "Copy Selected version" }),
  );
  await pass(50);
  expect(writeText).toHaveBeenCalledWith(
    expect.stringContaining("Former page · Page 3"),
  );
  expect(screen.getByText("Copied")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await pass(200);
  expect.soft(screen.queryByText("Copied")).toBeNull();
  expect.soft(columnText("Selected version")).toContain("Former page · Page 3");
  expect(screen.getByText(/Page 1 refers to the same page/)).toBeTruthy();
});

test("keeps different menu destinations distinct when the list fails and retries it", async () => {
  await compareMenuPages(Promise.resolve(new Response(null, { status: 503 })));
  expect(columnText("Selected version")).toContain("Meet us · Page 1");
  expect(columnText("Current draft")).toContain("Meet us · Page 2");
  expect(columnText("Current draft")).toContain("details unavailable");
  fireEvent.click(
    screen.getByRole("button", { name: "Copy Selected version" }),
  );
  await pass(50);
  const copy = screen.getByRole("textbox", { name: "Selected version" });
  expect(copy.textContent).toContain("Meet us · Page 1");
  expect(copy.textContent).toContain("Contact · Page 2");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await pass(200);
  expect(columnText("Current draft")).toContain("Write to us (/team/contact)");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("names page destinations and copies nested links with full addresses", async () => {
  await compareMenuPages();
  expect(columnText("Current draft")).toContain("Write to us (/team/contact)");
  fireEvent.click(
    screen.getByRole("button", { name: "Copy Selected version" }),
  );
  await pass(50);
  const copy = screen.getByRole("textbox", { name: "Selected version" });

  if (!(copy instanceof HTMLTextAreaElement)) {
    throw new TypeError("Expected copyable text");
  }

  expect(copy.value).toContain("Our team (/team)");
  expect(copy.value).toContain("Write to us (/team/contact)");
  expect(copy.value).toContain("Former page · Page 3");
  expect(copy.value).not.toContain(PERSON);
});

test.each([
  [false, "History starts with the next save"],
  [true, "The live version is older than this history"],
] as const)(
  "explains menu history that begins after rollout with entries %s",
  async (kept, notice) => {
    network.session = (pathname) =>
      pathname.endsWith("/menu-history")
        ? Response.json({
            entries: kept
              ? [
                  {
                    id: VERSION,
                    title: "New menu",
                    cause: "Saved",
                    by: "You",
                    savedAt: OPENED,
                    published: false,
                    live: false,
                    current: true,
                  },
                ]
              : [],
            current: { label: "Menu today", updatedAt: OPENED },
            selected: null,
            publicationKnown: true,
            liveBeforeHistory: kept,
          })
        : null;
    await openStudioEditor({ collection: "navigation" });
    fireEvent.click(screen.getByRole("button", { name: "Menu history" }));
    await pass(100);
    expect(screen.getByRole("dialog").textContent).toContain(notice);
  },
);

async function openHistoryList(menu: boolean) {
  const editor = await openStudioEditor(
    menu ? { collection: "navigation" } : { versionView: <PageHistory /> },
  );

  if (menu) {
    fireEvent.click(screen.getByRole("button", { name: "Menu history" }));
    await pass(100);
  }

  return async (name: RegExp) => {
    if (menu) {
      fireEvent.click(screen.getByRole("button", { name }));
    } else {
      const link = screen.getByRole("link", { name });
      window.history.replaceState(null, "", link.getAttribute("href"));
      await editor.pageDataArrives({ updatedAt: OPENED });
    }

    await pass(150);
  };
}

test.each([
  ["page", 20, 4],
  ["menu", 20, 4],
  ["page", 40, 6],
  ["menu", 40, 6],
  ["page", 4, 3],
  ["menu", 4, 3],
] as const)(
  "keeps the last loaded %s entry of %i through a new save without announcing older versions",
  async (kind, count, reads) => {
    const menu = kind === "menu";

    const entries = Array.from(
      { length: count === 4 ? 5 : count + 11 },
      (_, index) => ({
        id: `77777777-7777-4777-8777-${String(index).padStart(12, "0")}`,
        title: `Entry ${index}`,
        by: null,
        savedAt: new Date(Date.parse(OPENED) - index * 1000).toISOString(),
        cause: "Saved",
        published: false,
        live: false,
        current: false,
      }),
    );

    let savedNew = false;

    network.session = (path) => {
      if (!path.endsWith("-history")) {
        return null;
      }

      const params = network.historyRequests.at(-1);
      const selected = params?.get("version");
      const before = params?.get("before")?.split(",")[1];

      const start = before
        ? entries.findIndex((item) => item.id === before) + 1
        : Number(!savedNew);

      const batch = selected
        ? entries.filter((item) => item.id === selected)
        : entries.slice(start, start + 20);

      const last = batch.at(-1);

      return Response.json({
        before:
          !selected && last && start + batch.length < entries.length
            ? `${last.savedAt},${last.id}`
            : null,
        entries: batch,
        selected: selected ? { title: "Previous", label: "Previous" } : null,
        current: { updatedAt: savedNew ? NEWER : OPENED },
        publicationKnown: true,
      });
    };

    const follow = await openHistoryList(menu);

    if (count === 40) {
      fireEvent.click(
        screen.getByRole("button", { name: "Show older versions" }),
      );
      await pass(1400);
    }

    const name = new RegExp(`^Compare Entry ${count},`);
    await follow(name);
    const heard = observeAnnouncements();
    savedNew = true;
    await follow(/^All versions/);
    await pass(1400);
    heard.disconnect();
    expect(screen.getByText("Entry 0")).toBeTruthy();
    expect(heard.messages.join(" ")).not.toMatch(/older version/);
    expect(screen.getByRole(menu ? "button" : "link", { name })).toBe(
      document.activeElement,
    );
    expect(network.historyRequests).toHaveLength(reads);
  },
);

test.each([
  ["menu", false],
  ["page", false],
  ["menu", true],
  ["page", true],
] as const)(
  "keeps the opened %s entry while refreshing every loaded batch with a failure %s",
  async (kind, fails) => {
    const menu = kind === "menu";
    const pending = Promise.withResolvers<Response>();

    const refreshed = () =>
      Response.json({
        before: `${OLDER},${VERSION}`,
        entries: [{ ...entry(VERSION, "New spring"), current: true }],
        current: { updatedAt: NEWER },
        selected: null,
        publicationKnown: true,
      });

    const entry = (id: string, title: string) => ({
      id,
      title,
      by: null,
      savedAt: OLDER,
      cause: "Saved",
      published: false,
      live: false,
      current: false,
    });

    const last = entry(PERSON, "Winter");

    network.session = (path) => {
      if (!path.endsWith("-history")) {
        return null;
      }

      const params = network.historyRequests.at(-1);
      const version = params?.get("version");
      const older = version || params?.get("before");
      const reads = network.historyRequests.length;

      if (!older && reads > 3) {
        return reads === 4 ? pending.promise : refreshed();
      }

      return Response.json({
        before: older ? null : `${OLDER},${VERSION}`,
        entries: older
          ? [{ ...last, live: reads > 4 }]
          : [entry(VERSION, "Spring")],
        current: { updatedAt: OPENED },
        selected: version ? { title: "Winter", label: "Winter" } : null,
        publicationKnown: !version,
      });
    };

    const follow = await openHistoryList(menu);

    fireEvent.click(
      screen.getByRole("button", { name: "Show older versions" }),
    );
    await pass(150);
    await follow(/^Compare Winter/);
    expect(
      screen.getByText(/Publication details are unavailable/),
    ).toBeTruthy();
    await follow(/^All versions/);
    expect(
      screen.queryByText(/Publication details are unavailable/),
    ).toBeNull();

    const winter = screen.getByRole(menu ? "button" : "link", {
      name: /^Compare Winter/,
    });

    expect(winter).toBe(document.activeElement);
    expect(screen.getByText("Spring")).toBeTruthy();
    expect(network.historyRequests).toHaveLength(4);
    pending.resolve(fails ? new Response(null, { status: 503 }) : refreshed());
    await pass(250);

    expect(pageAlerts()).toEqual(
      fails ? ["This list may be out of date."] : [],
    );
    expect(winter).toBe(document.activeElement);

    if (fails) {
      const retry = screen.getByRole("button", { name: "Try again" });
      retry.focus();
      fireEvent.click(retry);
      await pass(250);
    }

    expect(screen.queryByText(/out of date/)).toBeNull();
    expect(network.historyRequests).toHaveLength(fails ? 6 : 5);
    expect(network.historyRequests.at(-1)?.get("before")).toBe(
      `${OLDER},${VERSION}`,
    );
    expect(screen.getByText("New spring")).toBeTruthy();
    expect(screen.getByText("Live now")).toBeTruthy();
    expect(winter).toBe(document.activeElement);
  },
);

test("refreshes menu history when a restore finishes after returning to the list with new typing", async () => {
  await openMenuVersion();
  const gate = held();
  network.answers.push(gate.answer);
  await restoreMenu();
  await closeMenuHistory();
  type("label", "Writing while restoring");
  await pass(100);
  fireEvent.click(screen.getByRole("button", { name: "Menu history" }));
  await pass(150);
  const before = network.historyRequests.length;
  gate.release(saved);
  await pass(250);
  expect(network.historyRequests).toHaveLength(before + 1);
  expect(field("label").value).toBe("Writing while restoring");
});

test("checks the last menu batch for a live version older than history after a retry", async () => {
  const cursor = `${OLDER},${VERSION}`;
  let fail = true;

  network.session = (path) => {
    if (!path.endsWith("/menu-history")) {
      return null;
    }

    const next = network.historyRequests.at(-1)?.get("before") === cursor;

    if (next && fail) {
      fail = false;

      return new Response(null, { status: 503 });
    }

    return Response.json({
      before: next ? null : cursor,
      entries: [
        {
          id: next ? PERSON : VERSION,
          title: next ? "Earlier menu" : "Recent menu",
          by: null,
          savedAt: OLDER,
          cause: "Saved",
          published: false,
          live: false,
          current: false,
        },
      ],
      current: { updatedAt: OPENED },
      selected: null,
      publicationKnown: true,
      liveBeforeHistory: next,
    });
  };

  await openStudioEditor({ collection: "navigation" });
  fireEvent.click(screen.getByRole("button", { name: "Menu history" }));
  await pass(150);
  expect(screen.queryByText(/older than this history/)).toBeNull();
  const more = screen.getByRole("button", { name: "Show older versions" });
  more.focus();
  fireEvent.click(more);
  await pass(100);
  expect(screen.getByText(/couldn’t load older versions/)).toBeTruthy();
  fireEvent.click(more);
  await pass(150);
  expect(screen.getByRole("button", { name: /Compare Earlier menu/ })).toBe(
    document.activeElement,
  );
  expect(screen.getByText(/older than this history/)).toBeTruthy();
});

test("opens menu history, compares ordered links and restores through one checked save", async () => {
  menuAnswers();
  await openStudioEditor({ collection: "navigation" });
  fireEvent.click(screen.getByRole("button", { name: "Menu history" }));
  await pass(100);
  fireEvent.click(screen.getByRole("button", { name: /^Compare Old menu/ }));
  await pass(100);
  expect(
    screen.getByText(/https:\/\/harbor.example\/about/).textContent,
  ).toContain("Learn");
  expect(screen.getByText(/Menu today/).textContent).toContain("Home");
  network.answers.push(failed(409));
  fireEvent.click(
    screen.getByRole("button", { name: "Restore as a new draft" }),
  );
  await pass(100);
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await pass(300);
  expect(network.saves).toHaveLength(1);
  expect(sent("loaded-at")).toEqual([OPENED]);
  expect(sent("save-key")[0]).toBeTruthy();
  expect(network.saves[0]?.bytes).toBe(
    JSON.stringify({ restoreVersion: VERSION }),
  );
  expect(screen.getByText(/The draft has changed/)).toBeTruthy();
});

test.each([true, false])(
  "explains an empty last batch and respects focus moved away %s",
  async (moved) => {
    const last = Promise.withResolvers<Response>();

    network.session = (pathname) => {
      if (!pathname.endsWith("/page-history")) {
        return null;
      }

      if (network.historyRequests.at(-1)?.has("before")) {
        return last.promise;
      }

      return Response.json({
        before: `${OLDER},${VERSION}`,
        entries: [
          {
            id: VERSION,
            title: "Only remaining",
            by: null,
            savedAt: OLDER,
            cause: "Saved",
            published: false,
            live: false,
            current: false,
          },
        ],
        current: { updatedAt: OPENED },
        selected: null,
        publicationKnown: true,
      });
    };

    await openStudioEditor({ versionView: <PageHistory /> });
    await pass(100);
    const older = screen.getByRole("button", { name: "Show older versions" });
    const entry = screen.getByRole("link", { name: /^Compare Only remaining/ });
    const away = screen.getByRole("link", { name: "Another page" });
    older.focus();
    fireEvent.click(older);
    await pass(100);

    if (moved) {
      away.focus();
    }

    last.resolve(
      Response.json({
        before: null,
        entries: [],
        current: { updatedAt: OPENED },
        selected: null,
        publicationKnown: false,
      }),
    );
    await pass(1400);
    expect.soft(document.activeElement).toBe(moved ? away : entry);
    expect
      .soft(document.querySelector('[data-ui-sdk-announcer=""]')?.textContent)
      .toContain("No older versions");
    expect(
      screen.getByText(/Publication details are unavailable/),
    ).toBeTruthy();
  },
);

test("keeps focus through a failed second batch and announces older versions on retry", async () => {
  const pending = Promise.withResolvers<Response>();
  const cursor = `${OLDER},${VERSION}`;
  const again = Promise.withResolvers<Response>();
  const failures = [pending, again];

  network.session = (pathname) => {
    if (!pathname.endsWith("/page-history")) {
      return null;
    }

    const next = network.historyRequests.at(-1)?.get("before") === cursor;

    const failure = next ? failures.shift() : null;

    if (failure) {
      return failure.promise;
    }

    const entries = next
      ? [
          { id: PERSON, title: "Earlier" },
          { id: DOC, title: "Oldest" },
        ]
      : [{ id: VERSION, title: "Most recent" }];

    return Response.json({
      before: next ? null : cursor,
      entries: entries.map((entry) => ({
        ...entry,
        cause: "Saved",
        by: null,
        savedAt: OLDER,
        published: false,
        live: false,
        current: false,
      })),
      current: { updatedAt: OPENED },
      selected: null,
      publicationKnown: true,
    });
  };

  await openStudioEditor({ versionView: <PageHistory /> });
  await pass(100);
  const older = screen.getByRole("button", { name: "Show older versions" });
  older.focus();
  fireEvent.click(older);
  await pass(100);
  expect(older.matches(":disabled")).toBe(false);
  expect(older.getAttribute("aria-busy")).toBe("true");
  expect(older.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(older);
  expect(
    screen.getByRole("link", { name: /^Compare Most recent/ }).textContent,
  ).not.toContain("of 1");
  pending.resolve(new Response(null, { status: 503 }));
  await pass(100);
  expect(
    screen.getByText(/couldn’t load older versions/).getAttribute("role"),
  ).toBe("alert");
  expect(screen.getByText("Most recent")).toBeTruthy();
  expect(older.textContent).toBe("Show older versions");
  expect(document.activeElement).toBe(older);
  fireEvent.click(older);
  await pass(100);
  expect(screen.queryByText(/couldn’t load older versions/)).toBeNull();
  again.resolve(new Response(null, { status: 503 }));
  await pass(100);
  expect(
    screen.getByText(/couldn’t load older versions/).getAttribute("role"),
  ).toBe("alert");
  expect(document.activeElement).toBe(older);
  fireEvent.click(older);
  await pass(1400);
  expect(screen.queryByText(/couldn’t load older versions/)).toBeNull();
  expect(screen.getByText("Most recent")).toBeTruthy();
  expect(screen.getByText("Oldest")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Show older versions" }),
  ).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("link", { name: /^Compare Earlier.*entry 2 of 3$/ }),
  );
  expect(
    document.querySelector('[data-ui-sdk-announcer=""]')?.textContent,
  ).toContain("2 older versions");
});

test("keeps the three menu drafts separate for copying after a refused save", async () => {
  menuAnswers();
  await openStudioEditor({
    collection: "navigation",
    pageData: { values: { label: "Initial menu" } },
  });
  act(() =>
    refuseLoadedSave(loadedSaveKey("navigation", DOC), {
      ...stale,
      collection: "navigation",
    }),
  );
  await pass(100);
  fireEvent.click(screen.getByRole("button", { name: "Compare changes" }));
  await pass(100);

  for (const heading of [
    "Started from",
    "Current draft",
    "Your unsaved work",
  ]) {
    expect(screen.getByText(heading)).toBeTruthy();
  }

  expect(screen.getByText(/Menu today/)).toBeTruthy();
  expect(network.historyRequests.at(-1)?.get("currentOnly")).toBe("true");
  expect(screen.getAllByRole("button", { name: /^Copy/ })).toHaveLength(3);
  expect(network.saves).toHaveLength(0);
});

test("shows where formatting ends inside a sentence", () => {
  const rich = (bold: string, plain: string) => ({
    content: {
      root: {
        type: "root",
        children: [
          {
            type: "paragraph",
            children: [
              { type: "text", text: bold, format: 1 },
              { type: "text", text: plain, format: 0 },
            ],
          },
        ],
      },
    },
  });

  const comparison = comparePages(
    rich("Give", " today"),
    rich("Give today", ""),
  );

  const conflict = comparePages(null, null, rich("Give", " today"));
  expect(conflict.copy.local()).toBe("Give today");
  expect(comparison.original).toBe("[Bold: Give] today");
  expect(comparison.current).toBe("[Bold: Give today]");
});

test.each([
  [{ type: "list", listType: "bullet" }, "Bulleted list"],
  [
    { type: "list", listType: "number", start: 3 },
    "Numbered list starting at 3",
  ],
  [{ type: "list", listType: "check" }, "Checklist"],
  [{ type: "listitem", checked: true }, "Checked"],
  [{ type: "listitem", checked: false }, "Unchecked"],
  [{ type: "quote" }, "Quotation"],
  [{ type: "horizontalrule" }, "Divider"],
  [{ type: "paragraph", indent: 2 }, "Indent level 2"],
] as const)("distinguishes block formatting for %s", (node, expected) => {
  const rich = (block: JsonBodyObject) => ({
    content: {
      root: {
        type: "root",
        children: [{ children: [{ type: "text", text: "Words" }], ...block }],
      },
    },
  });

  const comparison = comparePages(rich({ type: "paragraph" }), rich(node));
  expect(comparison.current).toContain(expected);
  expect(comparison.current).not.toBe(comparison.original);
});

test("distinguishes heading level and formatting with identical words", () => {
  const draft = (tag: string, format: number) => ({
    content: {
      root: {
        type: "root",
        children: [
          {
            type: "heading",
            tag,
            children: [{ type: "text", text: "Welcome", format }],
          },
        ],
      },
    },
  });

  const comparison = comparePages(
    draft("h2", 0),
    draft("h3", 0),
    draft("h2", 3),
  );

  expect(comparison.original).toBe("Heading 2 · Welcome");
  expect(comparison.current).toBe("Heading 3 · Welcome");
  expect(comparison.local).toBe("Heading 2 · [Bold, Italic: Welcome]");
});
