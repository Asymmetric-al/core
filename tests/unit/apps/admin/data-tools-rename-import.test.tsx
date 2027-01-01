// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Activity, useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ImportPage } from "../../../../apps/admin/features/data-tools/import-page/import-page";
import { QueryClientProvider } from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  COLUMN_WORDS,
  PAGE_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import {
  answer,
  button,
  ID,
  importWith,
  namesOfChanges,
  pass,
  press,
  readAgain,
  refuse,
  reviewServer,
  saved,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const OLD_NAME = "People import, 4 Nov 2026, 10:42";
const NEW_NAME = "Spring letter 2027";
const THEIR_NAME = "Families of the north";
const OTHER_NAME = "People of the south";
const OTHER_ID = "0c9d2f34-1b7e-4a52-8f60-3f2f6d8e7a55";
const HIDDEN_NAME = "Import name hidden";
const WHEN = "5 November 2026, 09:15 Indochina Time";
const RENAME = "Rename import";
const SAVED = "The new name is saved.";
const ANY_ID: unknown = expect.any(String);

const named = (
  name: string,
  version: number | null,
  changes: Partial<ImportAnswer> = {},
): ImportAnswer =>
  importWith(
    { new: 3 },
    {
      name,
      renamed: (version ?? 0) > 0 ? { by: "Dana Reyes", when: WHEN } : null,
      rename: version === null ? null : { version },
      ...changes,
    },
  );

let server: ReviewServer;

const page = (hidden: boolean, name: string | null, importId = ID) => (
  <NuqsTestingAdapter hasMemory>
    <QueryClientProvider client={getQueryClient()}>
      <ImportPage importId={importId} hidden={hidden} name={name} />
    </QueryClientProvider>
  </NuqsTestingAdapter>
);

const open = async (hidden = false) => {
  getQueryClient().clear();
  const { rerender } = render(page(hidden, hidden ? null : OLD_NAME));
  await pass();

  return rerender;
};

const title = () => screen.getByRole("heading", { level: 2 });

const field = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Import name" });

const noForm = () => screen.queryByRole("textbox", { name: "Import name" });

const form = () => within(field().form ?? document.body);

const write = async (name: string) => {
  fireEvent.change(field(), { target: { value: name } });
  await pass();
};

const save = async (name: string) => {
  await write(name);
  await press(button("Save name"));
};

const sentNames = () => server.askedFor("POST name").map(({ sent }) => sent);

beforeEach(() => {
  vi.useFakeTimers();
  server = reviewServer();
  server.shows(named(OLD_NAME, 0));
  server.on("POST name", ({ sent }) => {
    server.shows(named(z.string().parse(sent.name), 1));

    return answer(saved(7));
  });
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  server.observer.disconnect();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("#2580 the name of an import on its page", () => {
  it("says who gave the name and when, apart from who started the import", async () => {
    server.shows(named(NEW_NAME, 2));
    await open();

    expect(title().textContent).toBe(NEW_NAME);
    const renamed = screen.getByText(/^Renamed by/u);
    expect(renamed.textContent).toBe(`Renamed by Dana Reyes, ${WHEN}`);
    expect(screen.getByText(/^Started by/u).textContent).toBe(
      "Started by Grace Field",
    );
  });

  it("says nothing about a change of name when there was none", async () => {
    await open();

    expect(title().textContent).toBe(OLD_NAME);
    expect(screen.queryByText(/Renamed by/u)).toBeNull();
  });

  it.each([
    ["follows it only", { rename: null, followOnly: true, prepared: null }],
    ["got an answer without that field", { rename: undefined }],
  ])("offers no change of name to somebody who %s", async (_who, changes) => {
    server.shows(named(OLD_NAME, null, changes));
    await open();

    expect(title().textContent).toBe(OLD_NAME);
    expect(screen.queryByRole("button", { name: RENAME })).toBeNull();
  });

  it("saves a new name, shows it, says so once and gives the focus back", async () => {
    await open();
    await press(button(RENAME));

    expect(document.activeElement).toBe(field());
    expect(field().value).toBe(OLD_NAME);
    expect([field().selectionStart, field().selectionEnd]).toEqual([
      0,
      OLD_NAME.length,
    ]);
    expect(title().textContent).toBe(OLD_NAME);

    await save(`  ${NEW_NAME}  `);

    expect(sentNames()).toEqual([
      {
        operationId: ANY_ID,
        expectedVersion: 0,
        name: NEW_NAME,
      },
    ]);
    expect(title().textContent).toBe(NEW_NAME);
    expect(noForm()).toBeNull();
    expect(document.activeElement).toBe(button(RENAME));
    await pass(3000);
    expect(server.messages.filter((message) => message === SAVED)).toEqual([
      SAVED,
    ]);
  });

  it.each(["", "   ", "\u200B\u2060"])(
    "needs a name, and keeps the old one, for “%s”",
    async (given) => {
      await open();
      await press(button(RENAME));
      await save(given);

      expect(form().getByRole("alert").textContent).toBe("A name is needed.");
      expect(form().getByRole("alert").textContent).toBe(
        OUTCOMES.name_needed.reason,
      );
      expect(field().getAttribute("aria-invalid")).toBe("true");
      expect(field().getAttribute("aria-describedby")).toBe(
        form().getByRole("alert").id,
      );
      expect(document.activeElement).toBe(field());
      expect(title().textContent).toBe(OLD_NAME);
      expect(sentNames()).toEqual([]);

      await write(NEW_NAME);
      expect(form().queryByRole("alert")).toBeNull();
      expect(field().getAttribute("aria-invalid")).toBeNull();
    },
  );

  it("says how long a name can be instead of cutting it", async () => {
    await open();
    await press(button(RENAME));
    await save("a".repeat(201));

    expect(form().getByRole("alert").textContent).toBe(
      "A name can have at most 200 characters.",
    );
    expect(field().value).toHaveLength(201);
    expect(sentNames()).toEqual([]);
  });

  it("closes without a change on Cancel", async () => {
    await open();
    await press(button(RENAME));
    await write(NEW_NAME);
    await press(button("Cancel"));

    expect(noForm()).toBeNull();
    expect(title().textContent).toBe(OLD_NAME);
    expect(document.activeElement).toBe(button(RENAME));
    expect(sentNames()).toEqual([]);

    await press(button(RENAME));
    expect(field().value).toBe(OLD_NAME);
  });

  it("shows the name somebody else gave first, and keeps the typed one to save again", async () => {
    await open();
    await press(button(RENAME));
    server.on("POST name", () => {
      server.shows(named(THEIR_NAME, 1));

      return refuse("changed_elsewhere");
    });
    await save(NEW_NAME);

    expect(title().textContent).toBe(THEIR_NAME);
    expect(field().value).toBe(NEW_NAME);
    expect(screen.getByText(OUTCOMES.changed_elsewhere.reason)).toBeTruthy();
    expect(
      screen.getByText(
        "This page now shows the latest version. Look at it before you go on.",
      ),
    ).toBeTruthy();

    server.on("POST name", () => {
      server.shows(named(NEW_NAME, 2));

      return answer(saved(7));
    });
    await press(button("Save name"));

    const [first, second] = sentNames();
    expect(second).toMatchObject({ expectedVersion: 1, name: NEW_NAME });
    expect(second?.operationId).not.toBe(first?.operationId);
    expect(title().textContent).toBe(NEW_NAME);
    expect(noForm()).toBeNull();
  });

  it("is kept out of what is remembered of a change on its way", async () => {
    await open();
    await press(button(RENAME));
    const reply = Promise.withResolvers<Response>();
    server.on("POST name", async () => await reply.promise);
    await save(NEW_NAME);

    expect(sentNames()).toMatchObject([{ name: NEW_NAME }]);
    expect(namesOfChanges()).toContain("same");
    expect(namesOfChanges()).not.toContain(NEW_NAME);
    reply.resolve(answer(saved(7)));
    await pass();
  });

  it("is another change when the person types another name after no answer came", async () => {
    await open();
    await press(button(RENAME));
    server.on(
      "POST name",
      async () => await Promise.reject(new TypeError("offline")),
    );
    await save(NEW_NAME);
    await pass(6000);
    await save(THEIR_NAME);
    await pass(6000);

    const operations = (name: string) =>
      new Set(
        sentNames().flatMap((sent) =>
          sent.name === name ? [sent.operationId] : [],
        ),
      );

    expect(operations(NEW_NAME).size).toBe(1);
    expect(operations(THEIR_NAME).size).toBe(1);
    expect([...operations(NEW_NAME)]).not.toEqual([...operations(THEIR_NAME)]);
  });

  it("shows the newer name when an answer was lost and somebody else was next", async () => {
    await open();
    await press(button(RENAME));
    let tries = 0;
    server.on("POST name", () => {
      tries += 1;

      if (tries === 1) {
        throw new TypeError("Failed to fetch");
      }

      server.shows(named(THEIR_NAME, 2));

      return refuse("changed_elsewhere");
    });
    await save(NEW_NAME);
    await pass(5000);

    const operations = sentNames().map(({ operationId }) => operationId);
    expect(operations).toHaveLength(2);
    expect(new Set(operations).size).toBe(1);
    expect(title().textContent).toBe(THEIR_NAME);
    expect(screen.getByText(/^Renamed by /u)).toBeTruthy();
    expect(field().value).toBe(NEW_NAME);
    expect(screen.getByText(OUTCOMES.changed_elsewhere.reason)).toBeTruthy();
  });

  it("doesn't save over a name that arrived while somebody was writing", async () => {
    await open();
    await press(button(RENAME));
    await write(NEW_NAME);
    server.shows(named(THEIR_NAME, 1));
    await readAgain();

    expect(title().textContent).toBe(THEIR_NAME);
    expect(field().value).toBe(NEW_NAME);
    await press(button("Save name"));
    expect(sentNames()).toMatchObject([{ expectedVersion: 0 }]);
  });

  it("asks again with the same operation when no answer came", async () => {
    await open();
    await press(button(RENAME));
    let tries = 0;
    server.on("POST name", ({ sent }) => {
      tries += 1;

      if (tries < 3) {
        throw new TypeError("Failed to fetch");
      }

      server.shows(named(z.string().parse(sent.name), 1));

      return answer(saved(7));
    });
    await save(NEW_NAME);
    await press(button(/Saving/u));
    await pass(5000);

    const operations = sentNames().map(({ operationId }) => operationId);
    expect(operations).toHaveLength(3);
    expect(new Set(operations).size).toBe(1);
    expect(title().textContent).toBe(NEW_NAME);
  });

  it("takes the form away and says why when the right to rename has ended", async () => {
    await open();
    await press(button(RENAME));
    server.on("POST name", () => {
      server.shows(named(OLD_NAME, null));

      return refuse("access_refused");
    });
    await save(NEW_NAME);

    expect(noForm()).toBeNull();
    expect(screen.queryByRole("button", { name: RENAME })).toBeNull();
    expect(title().textContent).toBe(OLD_NAME);
    expect(screen.getByText(OUTCOMES.access_refused.reason)).toBeTruthy();
    expect(document.activeElement).toBe(title());
  });

  it("shows no name and no way to change it as soon as values are hidden", async () => {
    server.shows(named(NEW_NAME, 1));
    const rerender = await open();
    await press(button(RENAME));
    expect(title().textContent).toBe(NEW_NAME);

    server.on("GET", async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 1000);
      });

      return answer(
        named(NEW_NAME, null, {
          hidden: true,
          name: null,
          renamed: { by: "Name not available", when: WHEN },
          startedBy: "Name not available",
        }),
      );
    });

    act(() => {
      rerender(page(true, null));
    });

    const hides = () => {
      expect(title().textContent).toBe("Import name hidden");
      expect(noForm()).toBeNull();
      expect(screen.queryByRole("button", { name: RENAME })).toBeNull();

      for (const name of [OLD_NAME, NEW_NAME, "Dana Reyes"]) {
        expect(document.documentElement.outerHTML).not.toContain(name);
      }
    };

    hides();
    await pass(2000);
    hides();
    expect(within(document.body).getByText(/^Renamed by/u).textContent).toBe(
      `Renamed by Name not available, ${WHEN}`,
    );
  });

  it("hides the name as soon as an answer says that values are hidden somewhere else", async () => {
    await open();
    expect(title().textContent).toBe(OLD_NAME);

    server.shows(named(OLD_NAME, null, { hidden: true, name: null }));
    await readAgain();

    const hides = () => {
      expect(title().textContent).toBe("Import name hidden");
      expect(screen.queryByRole("button", { name: RENAME })).toBeNull();
      expect(document.documentElement.outerHTML).not.toContain(OLD_NAME);
    };

    hides();
    await readAgain();
    hides();

    server.on("GET", () => refuse("import_not_found"));
    await readAgain();
    hides();

    server.shows(named(OLD_NAME, 0));
    await readAgain();
    expect(title().textContent).toBe(OLD_NAME);
  });

  it("gives a half-written name back when values are shown again, and leaves the focus alone", async () => {
    const rerender = await open();
    await press(button(RENAME));
    await write(NEW_NAME);
    act(() => {
      field().blur();
    });

    server.shows(named(OLD_NAME, null, { hidden: true, name: null }));
    rerender(page(true, null));
    await pass();
    expect(noForm()).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(NEW_NAME);

    server.shows(named(OLD_NAME, 0));
    rerender(page(false, OLD_NAME));
    await pass();
    expect(field().value).toBe(NEW_NAME);
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps the name of the server on the screen until the import is read", async () => {
    server.on("GET", () => refuse("temporarily_unavailable"));
    await open();

    expect(title().textContent).toBe(OLD_NAME);
    expect(screen.queryByRole("button", { name: RENAME })).toBeNull();
  });
});

describe("#2566 the name of an import that can't be read any more", () => {
  const rename = async () => {
    const rerender = await open();
    await press(button(RENAME));
    await save(NEW_NAME);
    expect(title().textContent).toBe(NEW_NAME);

    return rerender;
  };

  const refuseReads = (code: OutcomeCode = "sign_in_needed") => {
    server.on("GET", () => refuse(code));
  };

  const pageText = () => document.documentElement.outerHTML;

  it.each(["sign_in_needed", "access_refused", "import_not_found"] as const)(
    "stays the newest one after %s",
    async (code) => {
      await rename();
      refuseReads(code);
      await readAgain();

      expect(screen.getByText(OUTCOMES[code].reason)).toBeTruthy();
      expect(title().textContent).toBe(NEW_NAME);
      expect(pageText()).not.toContain(OLD_NAME);
    },
  );

  it("stays hidden after an answer said that values are hidden", async () => {
    await rename();
    server.shows(named(NEW_NAME, null, { hidden: true, name: null }));
    await readAgain();
    refuseReads();
    await readAgain();

    expect(title().textContent).toBe(HIDDEN_NAME);
    expect(pageText()).not.toContain(NEW_NAME);
  });

  it("is what the server says after values were hidden and shown again", async () => {
    const rerender = await rename();
    refuseReads();
    rerender(page(true, null));
    await pass();
    expect(title().textContent).toBe(HIDDEN_NAME);
    expect(pageText()).not.toContain(NEW_NAME);

    rerender(page(false, THEIR_NAME));
    await pass();
    expect(title().textContent).toBe(THEIR_NAME);
  });

  it("is never the name of another import, and is asked for anew on return", async () => {
    const rerender = await rename();
    rerender(page(false, OTHER_NAME, OTHER_ID));
    await pass();
    expect(title().textContent).toBe(OTHER_NAME);

    refuseReads();
    rerender(page(false, THEIR_NAME));
    await pass();
    expect(title().textContent).toBe(THEIR_NAME);
  });

  it("is never the name of another import, not even for a moment", async () => {
    const titles: (string | null | undefined)[] = [];

    function Seen({ importId }: { importId: string }) {
      useLayoutEffect(() => {
        titles.push(document.querySelector("h2")?.textContent);
      }, [importId]);

      return null;
    }

    const both = (importId: string, name: string) => (
      <>
        {page(false, name, importId)}
        <Seen importId={importId} />
      </>
    );

    getQueryClient().clear();
    const { rerender } = render(both(ID, OLD_NAME));
    await pass();
    rerender(both(OTHER_ID, OTHER_NAME));

    expect(titles).toEqual([OLD_NAME, OTHER_NAME]);
  });
});

describe("#2580 the name form when the import can't be read again", () => {
  const alerts = () =>
    screen
      .queryAllByRole("alert")
      .map(({ textContent }) => textContent)
      .join(" ");

  const busy = () => refuse("temporarily_unavailable");

  it("says that a name is saved also when the page doesn't show it yet", async () => {
    await open();
    server.on("POST name", () => {
      server.on("GET", busy);

      return answer(saved(7));
    });
    await press(button(RENAME));
    await save(NEW_NAME);
    await pass(8000);

    expect(noForm()).toBeNull();
    expect(server.messages).toContain(SAVED);
  });

  it("says nothing of a name that is saved while the import can't be shown", async () => {
    await open();
    const reached = Promise.withResolvers<null>();
    server.on("POST name", async () => {
      await reached.promise;
      server.on("GET", busy);

      return answer(saved(7));
    });
    await press(button(RENAME));
    await save(NEW_NAME);
    server.on("GET", () => refuse("sign_in_needed"));
    await readAgain();
    reached.resolve(null);
    await pass(8000);

    expect(server.messages).not.toContain(SAVED);
  });

  it("doesn't call a name the latest that was read before the change was refused", async () => {
    await open();
    await press(button(RENAME));
    await write(NEW_NAME);
    server.shows(named(THEIR_NAME, 1));
    await readAgain();
    expect(title().textContent).toBe(THEIR_NAME);
    server.on("POST name", () => {
      server.on("GET", busy);

      return refuse("changed_elsewhere");
    });
    await press(button("Save name"));
    await pass(8000);
    expect(alerts()).toContain(OUTCOMES.changed_elsewhere.reason);
    expect(alerts()).not.toContain(PAGE_WORDS.showsLatest);

    await press(button("Save name"));
    expect(sentNames().map(({ expectedVersion }) => expectedVersion)).toEqual([
      0, 0,
    ]);
  });

  it("doesn't call a name the latest that was asked for before the change was refused", async () => {
    await open();
    const reply = Promise.withResolvers<Response>();
    server.on("POST name", async () => await reply.promise);
    await press(button(RENAME));
    await save(NEW_NAME);
    server.on("GET", () => refuse("sign_in_needed"));
    await readAgain();
    expect(noForm()).toBeNull();
    const reading = Promise.withResolvers<null>();
    server.on("GET", async () => {
      await reading.promise;

      return answer(named(OLD_NAME, 0));
    });
    await press(button(PAGE_WORDS.tryAgain));
    reply.resolve(refuse("changed_elsewhere"));
    await pass();
    reading.resolve(null);
    await pass(1000);
    expect(title().textContent).toBe(OLD_NAME);
    expect(alerts()).toContain(OUTCOMES.changed_elsewhere.reason);
    expect(alerts()).not.toContain(PAGE_WORDS.showsLatest);

    server.shows(named(THEIR_NAME, 1));
    await readAgain();
    expect(alerts()).toContain(PAGE_WORDS.showsLatest);
  });

  it.each(["during", "after"] as const)(
    "goes on with the same change when no answer came and a newer name is read %s its tries",
    async (when) => {
      await open();
      await press(button(RENAME));
      server.on("POST name", () => {
        server.on("GET", busy);

        return refuse("changed_elsewhere");
      });
      await save(NEW_NAME);
      await pass(8000);
      server.on("POST name", busy);
      await press(button("Save name"));

      const reads = async () => {
        server.shows(named(THEIR_NAME, 1));
        await readAgain();
      };

      const tries = async () => {
        await pass(8000);
      };

      const [first, second] =
        when === "during" ? [reads, tries] : [tries, reads];

      await first();
      await second();
      expect(title().textContent).toBe(THEIR_NAME);
      expect(alerts().trim()).toBe(PAGE_WORDS.notKnown);
      await press(button("Save name"));

      const [refused, ...again] = sentNames();
      expect(again).toHaveLength(5);
      expect(new Set(again.map((sent) => JSON.stringify(sent))).size).toBe(1);
      expect(again[0]).toMatchObject({ expectedVersion: 0, name: NEW_NAME });
      expect(again[0]?.operationId).not.toBe(refused?.operationId);
    },
  );

  it("doesn't save over a later name than the one that was read after the refusal", async () => {
    await open();
    await press(button(RENAME));
    await write(NEW_NAME);
    server.shows(named(THEIR_NAME, 1));
    await readAgain();
    server.on("POST name", () => {
      server.on("GET", busy);

      return refuse("changed_elsewhere");
    });
    await press(button("Save name"));
    await pass(8000);
    expect(alerts()).not.toContain(PAGE_WORDS.showsLatest);

    server.shows(named(THEIR_NAME, 1));
    await readAgain();
    expect(alerts()).toContain(PAGE_WORDS.showsLatest);

    server.shows(named(OTHER_NAME, 2));
    await readAgain();
    expect(title().textContent).toBe(OTHER_NAME);
    expect(alerts()).not.toContain(PAGE_WORDS.showsLatest);
    await press(button("Save name"));
    expect(sentNames().at(-1)).toMatchObject({ expectedVersion: 1 });
  });
});

describe("#2580 a new name that isn't saved after its page was left", () => {
  const notice = () => screen.queryByRole("button", { name: PAGE_WORDS.goOn });

  const alerts = () =>
    screen
      .queryAllByRole("alert")
      .map(({ textContent }) => textContent)
      .filter((text) => text !== "");

  const shown = (mode: "hidden" | "visible") => (
    <Activity mode={mode}>{page(false, OLD_NAME)}</Activity>
  );

  describe("with no other page of the import open", () => {
    const leaves = async (reply: () => Promise<Response> | Response) => {
      const reached = Promise.withResolvers<null>();
      server.on("POST name", async () => {
        await reached.promise;

        return await reply();
      });
      getQueryClient().clear();
      const { rerender } = render(shown("visible"));
      await pass();
      await press(button(RENAME));
      await save(NEW_NAME);
      rerender(shown("hidden"));
      await pass();
      reached.resolve(null);
      await pass(8000);
      rerender(shown("visible"));
      await pass(2000);
    };

    const savesNow = async (version: number) => {
      server.on("POST name", () => {
        server.shows(named(NEW_NAME, version + 1));

        return answer(saved(7));
      });
      await press(button("Save name"));
      expect(sentNames().at(-1)).toMatchObject({
        expectedVersion: version,
        name: NEW_NAME,
      });
      expect(title().textContent).toBe(NEW_NAME);
      expect(noForm()).toBeNull();
    };

    it.each([
      [
        "the connection failed",
        async () => await Promise.reject(new TypeError("offline")),
      ],
      ["the server was busy", () => refuse("temporarily_unavailable")],
    ])(
      "keeps what was typed, and asks again with the same operation, after %s",
      async (_why, reply) => {
        server.shows(named(OLD_NAME, 4));
        await leaves(reply);

        expect(field().value).toBe(NEW_NAME);
        expect(alerts()).toEqual([PAGE_WORDS.notKnown]);
        await savesNow(4);
        expect(
          new Set(sentNames().map(({ operationId }) => operationId)).size,
        ).toBe(1);
      },
    );

    it("asks for the same change again when the lost answer had saved the name", async () => {
      await leaves(async () => {
        server.shows(named(NEW_NAME, 1));

        return await Promise.reject(new TypeError("offline"));
      });

      expect(title().textContent).toBe(NEW_NAME);
      await savesNow(0);
      expect(
        new Set(sentNames().map(({ operationId }) => operationId)).size,
      ).toBe(1);
    });

    it("keeps what was typed beside the name that somebody else gave first", async () => {
      await leaves(() => {
        server.shows(named(THEIR_NAME, 1));

        return refuse("changed_elsewhere");
      });

      expect(title().textContent).toBe(THEIR_NAME);
      expect(field().value).toBe(NEW_NAME);
      expect(alerts()).toEqual([
        `${OUTCOMES.changed_elsewhere.reason}${PAGE_WORDS.showsLatest}`,
      ]);
      await savesNow(1);
    });

    it("keeps what was typed for the latest name when the page was left while it was read", async () => {
      const reading = Promise.withResolvers<null>();
      const { rerender } = render(shown("visible"));
      await pass();
      await press(button(RENAME));
      server.on("POST name", () => {
        server.on("GET", async () => {
          await reading.promise;

          return answer(named(THEIR_NAME, 1));
        });

        return refuse("changed_elsewhere");
      });
      await save(NEW_NAME);
      rerender(shown("hidden"));
      await pass();
      server.shows(named(THEIR_NAME, 1));
      reading.resolve(null);
      await pass(2000);
      rerender(shown("visible"));
      await pass(2000);

      expect(title().textContent).toBe(THEIR_NAME);
      expect(field().value).toBe(NEW_NAME);
      expect(alerts()).toEqual([
        `${OUTCOMES.changed_elsewhere.reason}${PAGE_WORDS.showsLatest}`,
      ]);
      await savesNow(1);
    });

    it("doesn't save over a name that arrives while the person looks at it", async () => {
      await leaves(() => {
        server.shows(named(THEIR_NAME, 1));

        return refuse("changed_elsewhere");
      });
      server.shows(named(OTHER_NAME, 2));
      await readAgain();
      expect(title().textContent).toBe(OTHER_NAME);
      await press(button("Save name"));

      expect(sentNames().at(-1)).toMatchObject({ expectedVersion: 1 });
    });

    it.each(["access_refused", "import_not_found"] as const)(
      "keeps nothing of it after %s",
      async (code) => {
        await leaves(() => refuse(code));

        expect(noForm()).toBeNull();
        expect(document.documentElement.outerHTML).not.toContain(NEW_NAME);
      },
    );

    it("keeps what was typed, and says why it isn't saved, after the person was signed out", async () => {
      await leaves(() => refuse("sign_in_needed"));

      expect(field().value).toBe(NEW_NAME);
      expect(alerts()).toEqual([SIGNED_OUT_BEFORE]);
      await savesNow(0);
    });
  });

  const SIGNED_OUT_BEFORE = COLUMN_WORDS.signedOutBefore;

  const closesBefore = async (code: OutcomeCode) => {
    const reply = Promise.withResolvers<Response>();
    server.on("POST name", async () => await reply.promise);
    await open();
    await press(button(RENAME));
    await save(NEW_NAME);
    cleanup();
    reply.resolve(refuse(code));
    await pass();
    render(page(false, OLD_NAME));
    await pass();
    expect(title().textContent).toBe(OLD_NAME);
  };

  it.each(["access_refused", "import_not_found"] as const)(
    "isn't told on a page opened again after %s",
    async (code) => {
      await closesBefore(code);

      expect(notice()).toBeNull();
    },
  );

  it("is told on a page opened again after the person was signed out", async () => {
    await closesBefore("sign_in_needed");

    expect(notice()).not.toBeNull();
  });

  it("says that the page shows the latest name only once it could be read", async () => {
    await open();
    await press(button(RENAME));
    server.on("POST name", () => {
      server.on("GET", () => refuse("temporarily_unavailable"));

      return refuse("changed_elsewhere");
    });
    await save(NEW_NAME);
    expect(field().value).toBe(NEW_NAME);
    const { reason, nextStep } = OUTCOMES.changed_elsewhere;
    expect(form().getByRole("alert").textContent).toBe(`${reason}${nextStep}`);

    server.shows(named(THEIR_NAME, 1));
    await readAgain();
    expect(title().textContent).toBe(THEIR_NAME);
    expect(field().value).toBe(NEW_NAME);
    expect(form().getByRole("alert").textContent).toBe(
      `${reason}${PAGE_WORDS.showsLatest}`,
    );
  });

  describe("when the import is refused meanwhile", () => {
    const savesLater = async (code: OutcomeCode) => {
      const reply = Promise.withResolvers<Response>();
      server.on("POST name", async () => await reply.promise);
      await open();
      await press(button(RENAME));
      await save(NEW_NAME);
      server.on("GET", () => refuse(code));
      await readAgain();
      expect(noForm()).toBeNull();

      return async (answered: Response) => {
        reply.resolve(answered);
        await pass(1000);
      };
    };

    const mayReadAgain = async () => {
      server.shows(named(OLD_NAME, 0));
      await press(button(PAGE_WORDS.tryAgain));
      await pass(1000);
    };

    it.each(["before", "after"] as const)(
      "is told in its form when it fails %s the person may read the import again",
      async (when) => {
        const finish = await savesLater("access_refused");

        const fails = async () => {
          await finish(refuse("request_refused"));
        };

        const [first, second] =
          when === "before" ? [fails, mayReadAgain] : [mayReadAgain, fails];

        await first();
        expect(alerts().join(" ")).not.toContain(
          OUTCOMES.request_refused.reason,
        );
        await second();

        expect(field().value).toBe(NEW_NAME);
        expect(form().getByRole("alert").textContent).toContain(
          OUTCOMES.request_refused.reason,
        );
        expect(alerts()).toHaveLength(1);
        expect(notice()).toBeNull();
      },
    );

    it.each(["request_refused", "sign_in_needed"] as const)(
      "is told on a page opened again when it was closed before the same person signed in after %s",
      async (code) => {
        const finish = await savesLater("sign_in_needed");
        await finish(refuse(code));
        cleanup();
        server.shows(named(OLD_NAME, 0));
        render(page(false, OLD_NAME));
        await pass(1000);

        expect(notice()).not.toBeNull();
      },
    );

    it.each([
      ["request_refused", OUTCOMES.request_refused.reason],
      ["sign_in_needed", COLUMN_WORDS.signedOutBefore],
    ] as const)(
      "is told in its form, and not again on a page opened later, when the same person signs in there after %s",
      async (code, reason) => {
        const finish = await savesLater("sign_in_needed");
        await finish(refuse(code));
        await mayReadAgain();
        expect(field().value).toBe(NEW_NAME);
        expect(alerts()).toHaveLength(1);
        expect(form().getByRole("alert").textContent).toContain(reason);
        cleanup();
        render(page(false, OLD_NAME));
        await pass(1000);

        expect(title().textContent).toBe(OLD_NAME);
        expect(notice()).toBeNull();
      },
    );

    it("is told on a page opened again when it stood in its form before the person was signed out", async () => {
      server.on("POST name", () => refuse("request_refused"));
      await open();
      await press(button(RENAME));
      await save(NEW_NAME);
      expect(alerts()).toHaveLength(1);
      server.on("GET", () => refuse("sign_in_needed"));
      await readAgain();
      cleanup();
      server.shows(named(OLD_NAME, 0));
      render(page(false, OLD_NAME));
      await pass(1000);

      expect(notice()).not.toBeNull();
    });

    it.each(["request_refused", "sign_in_needed"] as const)(
      "is told on a page opened again when its own only asked to sign in after %s",
      async (code) => {
        const reply = Promise.withResolvers<Response>();
        server.on("POST name", async () => await reply.promise);
        getQueryClient().clear();
        const { rerender } = render(shown("visible"));
        await pass();
        await press(button(RENAME));
        await save(NEW_NAME);
        rerender(shown("hidden"));
        await pass();
        server.on("GET", () => refuse("sign_in_needed"));
        reply.resolve(refuse(code));
        await pass(1000);
        rerender(shown("visible"));
        await pass(1000);
        expect(button(PAGE_WORDS.tryAgain)).toBeDefined();
        expect(noForm()).toBeNull();
        cleanup();
        server.shows(named(OLD_NAME, 0));
        render(page(false, OLD_NAME));
        await pass(1000);

        expect(title().textContent).toBe(OLD_NAME);
        expect(notice()).not.toBeNull();
      },
    );

    it("is still told in its form when its page was left while the import was refused", async () => {
      server.on("POST name", () => refuse("request_refused"));
      getQueryClient().clear();
      const { rerender } = render(shown("visible"));
      await pass();
      await press(button(RENAME));
      await save(NEW_NAME);
      server.on("GET", () => refuse("access_refused"));
      await readAgain();
      expect(noForm()).toBeNull();
      rerender(shown("hidden"));
      await pass();
      rerender(shown("visible"));
      await pass(1000);
      await mayReadAgain();

      expect(field().value).toBe(NEW_NAME);
      expect(form().getByRole("alert").textContent).toContain(
        OUTCOMES.request_refused.reason,
      );
      expect(notice()).toBeNull();
    });

    it("isn't announced on an import that can't be found any more", async () => {
      const finish = await savesLater("import_not_found");
      await finish(answer(saved(7)));

      expect(server.spoken).not.toContain(SAVED);
    });
  });

  describe.each([
    { where: "somewhere else", isHere: false },
    { where: "on this page", isHere: true },
  ])("when the values are hidden $where meanwhile", ({ isHere }) => {
    let rerender: Awaited<ReturnType<typeof open>>;

    const shows = async (hidden: boolean) => {
      server.shows(
        hidden
          ? named(OLD_NAME, null, { hidden, name: null })
          : named(OLD_NAME, 0),
      );

      if (isHere) {
        rerender(page(hidden, hidden ? null : OLD_NAME));
        await pass();
      } else {
        await readAgain();
      }
    };

    const hides = async () => {
      await shows(true);
      expect(title().textContent).toBe(HIDDEN_NAME);
      expect(noForm()).toBeNull();
    };

    const showsAgain = async () => {
      await shows(false);
      expect(title().textContent).toBe(OLD_NAME);
    };

    const savesLater = async () => {
      const reply = Promise.withResolvers<Response>();
      server.on("POST name", async () => await reply.promise);
      rerender = await open();
      await press(button(RENAME));
      await save(NEW_NAME);

      return async (answered: Response) => {
        reply.resolve(answered);
        await pass(1000);
      };
    };

    it.each(["before", "after"] as const)(
      "is told above when it failed %s that, and only in its form once they are shown again",
      async (when) => {
        const finish = await savesLater();

        const fails = async () => {
          await finish(refuse("request_refused"));
        };

        const [first, second] =
          when === "before" ? [fails, hides] : [hides, fails];

        await first();
        expect(notice()).toBeNull();
        await second();
        expect(notice()).not.toBeNull();
        expect(alerts().join(" ")).not.toContain(
          OUTCOMES.request_refused.reason,
        );
        await showsAgain();

        expect(field().value).toBe(NEW_NAME);
        expect(form().getByRole("alert").textContent).toContain(
          OUTCOMES.request_refused.reason,
        );
        expect(alerts()).toHaveLength(1);
        expect(notice()).toBeNull();
      },
    );

    it("keeps nothing of it once the person went on with what is saved", async () => {
      const finish = await savesLater();
      await hides();
      await finish(refuse("request_refused"));
      await press(button(PAGE_WORDS.goOn));
      await showsAgain();

      expect(noForm()).toBeNull();
      expect(alerts()).toEqual([]);
    });

    it("says nothing of a name that was saved", async () => {
      const finish = await savesLater();
      await hides();
      await finish(answer(saved(7)));
      expect(notice()).toBeNull();
      await showsAgain();

      expect(noForm()).toBeNull();
      expect(alerts()).toEqual([]);
    });

    it("keeps a name that somebody only typed", async () => {
      rerender = await open();
      await press(button(RENAME));
      await write(NEW_NAME);
      await hides();
      expect(notice()).toBeNull();
      await showsAgain();

      expect(field().value).toBe(NEW_NAME);
      expect(alerts()).toEqual([]);
    });
  });

  it("isn't told on a page opened again when its own had said so", async () => {
    server.on("POST name", () => refuse("changed_elsewhere"));
    await open();
    await press(button(RENAME));
    await save(NEW_NAME);
    expect(document.body.textContent).toContain(
      OUTCOMES.changed_elsewhere.reason,
    );
    cleanup();
    render(page(false, OLD_NAME));
    await pass();

    expect(title().textContent).toBe(OLD_NAME);
    expect(notice()).toBeNull();
  });

  const losesName = async () => {
    const reply = Promise.withResolvers<Response>();
    server.on("POST name", async () => await reply.promise);
    getQueryClient().clear();
    const first = render(shown("visible"));
    await pass();
    await press(button(RENAME));
    await save(NEW_NAME);
    first.rerender(shown("hidden"));
    const second = render(shown("visible"));
    await pass();
    expect(notice()).toBeNull();
    reply.resolve(refuse("changed_elsewhere"));
    await pass();
    expect(notice()).not.toBeNull();

    return async () => {
      second.rerender(shown("hidden"));
      first.rerender(shown("visible"));
      await pass();
    };
  };

  it("is the same change when nobody knows whether it is saved, whatever another page shows by then", async () => {
    server.on("POST name", () => refuse("temporarily_unavailable"));
    getQueryClient().clear();
    const first = render(shown("visible"));
    await pass();
    await press(button(RENAME));
    await save(NEW_NAME);
    first.rerender(shown("hidden"));
    const second = render(shown("visible"));
    server.shows(named(THEIR_NAME, 2));
    await readAgain();
    await pass(8000);
    expect(title().textContent).toBe(THEIR_NAME);
    expect(notice()).not.toBeNull();
    const before = sentNames().length;
    second.rerender(shown("hidden"));
    first.rerender(shown("visible"));
    await pass();
    expect(field().value).toBe(NEW_NAME);
    await press(button("Save name"));

    expect(sentNames().length).toBeGreaterThan(before);
    expect(
      new Set(
        sentNames().map(({ operationId, expectedVersion }) =>
          JSON.stringify([operationId, expectedVersion]),
        ),
      ).size,
    ).toBe(1);
    expect(sentNames().at(-1)).toMatchObject({ expectedVersion: 0 });
  });

  it("is told in its own form when the page comes back, and only there", async () => {
    const comesBack = await losesName();
    await comesBack();

    expect(field().value).toBe(NEW_NAME);
    expect(alerts().join(" ")).toContain(OUTCOMES.changed_elsewhere.reason);
    expect(notice()).toBeNull();
  });

  it("is told no more once the person went on with what is saved on another page", async () => {
    const comesBack = await losesName();
    await press(button(PAGE_WORDS.goOn));
    await comesBack();

    expect(alerts().join(" ")).not.toContain(OUTCOMES.changed_elsewhere.reason);
    expect(notice()).toBeNull();
    expect(noForm()).toBeNull();
  });
});
