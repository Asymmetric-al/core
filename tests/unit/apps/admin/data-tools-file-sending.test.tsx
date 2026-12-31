// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { hasUnsavedWork } from "../../../../packages/database/unsaved-work";
import { PART_BYTES } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import type {
  FileAnswer,
  FileStartAnswer,
  ImportAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { DONE_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-history";
import { FILE_STATE_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { openUploadScope, readFile } from "./file-fixture";
import {
  answer,
  button,
  checking,
  decided,
  ID,
  importWith,
  NO_OUTCOMES,
  openReview,
  pageOf,
  pass,
  plainRow,
  PREPARED,
  press,
  readAgain,
  refuse,
  reviewServer,
  saved,
  choiceIn,
  waiting,
  waitingRow,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const UPLOAD = "1c9f2f9e-0b1c-4a0e-8f5d-6f1f1b2f3a44";
const SECOND = "2d8e3a8f-1c2d-4b1f-9a6e-7a2a2c3a4b55";
const SIZE = PART_BYTES + 5;
const STOPPED = "This import changed, so we stopped sending your file.";
const CANCELLED = "We stopped sending your file.";

const CANT_SEND =
  "We can't send right now. Sending goes on by itself as soon as it can.";

const NOT_SENT =
  "We couldn't send your file for a while. Continue in a few minutes.";

const never = async () => await new Promise<Response>(() => {});

const uploadOf = (receivedBytes: number, uploadId = UPLOAD) =>
  Response.json({
    importId: ID,
    revision: receivedBytes === SIZE ? 8 : 7,
    uploadId,
    receivedBytes,
    finished: receivedBytes === SIZE,
    nextPart:
      receivedBytes === SIZE
        ? null
        : {
            address:
              "http://127.0.0.1:54321/storage/v1/object/upload/sign/staff-import-files/tenant/file/part?token=signed",
            byteLength: PART_BYTES,
          },
  });

const startWith = (...rows: FileStartAnswer["rows"]) =>
  Response.json({ separator: ",", rows } satisfies FileStartAnswer);

const draft = (
  file: FileAnswer | null,
  changes: Partial<ImportAnswer> = {},
): ImportAnswer =>
  importWith(
    {},
    {
      status: { code: "draft", label: "Draft" },
      groups: [],
      plan: null,
      prepared: {
        file,
        mapping: null,
        picked: null,
        fields: [],
        lockedFields: [],
      },
      ...changes,
    },
  );

const mapped = (changes: Partial<ImportAnswer> = {}): ImportAnswer =>
  draft(null, {
    prepared: {
      ...PREPARED,
      mapping: PREPARED.mapping && { ...PREPARED.mapping, confirmed: false },
    },
    ...changes,
  });

const give = async (...files: File[]) => {
  fireEvent.change(
    document.querySelector('input[type="file"]') ?? document.body,
    { target: { files } },
  );
  await pass();
};

const csv = (name = "mine.csv") => new File([new Uint8Array(SIZE)], name);

const replaceFile = async () => {
  await press(button(/^File/));
  await press(button("Choose another file"));
};

const heading = (name: string) => screen.queryByRole("heading", { name });

const alerts = () =>
  screen
    .queryAllByRole("alert")
    .map(({ textContent }) => textContent)
    .filter((text) => text !== "");

let server: ReviewServer;

beforeEach(async () => {
  await openUploadScope();
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  server = reviewServer();
  server.on("POST file", () => uploadOf(0));
  server.on("PUT file", ({ sent }) =>
    uploadOf(0, z.string().parse(sent.uploadId)),
  );
  server.on("PUT part", never);
  server.on("DELETE file", () => answer(saved(7)));
  server.on("GET file", () =>
    startWith(
      { row: 1, cells: ["Export"], count: 1 },
      { row: 2, cells: ["First name", "Email"], count: 2 },
    ),
  );
  server.on("GET rows", () => answer(pageOf([plainRow(2, "new")])));
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  server.observer.disconnect();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("#2558 the import changes while a file is being sent", () => {
  it("says that sending stopped when the person's own check ends", async () => {
    server.shows(checking(true));
    await openReview(server);
    await replaceFile();
    await give(csv());
    server.shows(importWith({ new: 4 }, { revision: 8 }));
    await pass(6000);

    expect(heading("Review and import")).not.toBeNull();
    expect(screen.getByText(STOPPED)).toBeDefined();
  });

  it("says that sending stopped when a colleague names the columns of the old file", async () => {
    server.shows(
      draft(readFile(), {
        status: { code: "checking_file", label: "Checking file" },
      }),
    );
    await openReview(server);
    await press(button("Choose another file"));
    await give(csv());
    server.shows(mapped({ revision: 8 }));
    await pass(6000);

    expect(heading("Confirm your columns")).not.toBeNull();
    expect(screen.getByText(STOPPED)).toBeDefined();
  });

  it("says that sending stopped when the server refuses the last part of an import that is ready to review", async () => {
    server.shows(importWith({ new: 4 }));
    await openReview(server);
    await replaceFile();
    server.on("PUT file", () => {
      server.shows(importWith({ new: 4 }, { revision: 8 }));

      return refuse("changed_elsewhere");
    });
    await give(csv());

    expect(heading("Review and import")).not.toBeNull();
    expect(screen.getByText(STOPPED)).toBeDefined();
  });

  it("says that sending stopped when the person's own slow save ends", async () => {
    const save = Promise.withResolvers<Response>();
    server.shows(draft(readFile()));
    server.on("POST header-row", async () => await save.promise);
    await openReview(server);
    fireEvent.click(screen.getByRole("radio", { name: "Row 2" }));
    await press(button("Use this row"));
    await press(button("Choose another file"));
    await give(csv());
    server.shows(mapped({ revision: 8 }));
    save.resolve(answer(saved()));
    await pass();
    await pass();

    expect(heading("Confirm your columns")).not.toBeNull();
    expect(screen.getByText(STOPPED)).toBeDefined();
  });

  it("shows the notice until the next decision is saved", async () => {
    waiting(server, waitingRow(2), waitingRow(3));
    await openReview(server, "?group=needs_decision");
    await replaceFile();
    server.on("PUT file", () => {
      server.shows(importWith({ needs_decision: 2 }, { revision: 8 }));

      return refuse("changed_elsewhere");
    });
    await give(csv());
    expect(screen.getByText(STOPPED)).toBeDefined();

    server.on("POST decisions", () => {
      server.shows(importWith({ needs_decision: 1 }, { revision: 9 }));

      return answer(decided({ revision: 9 }));
    });
    await press(choiceIn(2, "Leave out"));
    await pass();

    expect(screen.queryByText(STOPPED)).toBeNull();
  });

  it("says that sending stopped before the server had answered the start", async () => {
    server.shows(checking(true));
    await openReview(server);
    await replaceFile();
    server.on("POST file", never);
    await give(csv());
    server.shows(importWith({ new: 4 }, { revision: 8 }));
    await pass(6000);

    expect(screen.getByText(STOPPED)).toBeDefined();
  });

  it("says nothing more about a cancelled file whose start is answered late", async () => {
    const start = Promise.withResolvers<Response>();
    server.shows(checking(true));
    await openReview(server);
    await replaceFile();
    server.on("POST file", async () => await start.promise);
    await give(csv());
    await press(button("Cancel"));
    start.resolve(uploadOf(0));
    await pass();
    server.shows(importWith({ new: 4 }, { revision: 8 }));
    await pass(6000);

    expect(heading("Review and import")).not.toBeNull();
    expect(screen.queryByText(STOPPED)).toBeNull();
  });

  it("takes the person's own file for arrived when its answer is lost", async () => {
    server.shows(checking(true));
    await openReview(server);
    await replaceFile();
    await give(csv());
    server.shows(
      draft(
        readFile({
          id: UPLOAD,
          name: "mine.csv",
          state: "waiting",
          advice: FILE_STATE_WORDS.waiting,
          separator: null,
          summary: null,
        }),
        {
          revision: 8,
          status: { code: "checking_file", label: "Checking file" },
        },
      ),
    );
    await pass(6000);

    expect(screen.getByText("mine.csv")).toBeDefined();
    expect(alerts()).toEqual([]);
  });

  it("doesn't call a file stopped that arrived before a colleague sent another one", async () => {
    server.shows(draft(null));
    await openReview(server);
    server.on("PUT file", () => {
      server.shows(draft(readFile({ name: "theirs.csv" }), { revision: 9 }));

      return uploadOf(SIZE);
    });
    await give(csv());
    await pass();

    expect(screen.getByText("theirs.csv")).toBeDefined();
    expect(alerts()).toEqual([]);
  });

  it.each(["file_too_large", "upload_out_of_date"] as const)(
    "says nothing about an upload that had already ended with %s",
    async (code) => {
      server.shows(checking(true));
      await openReview(server);
      await replaceFile();
      server.on("PUT file", () => refuse(code));
      await give(csv());
      server.shows(importWith({ new: 4 }, { revision: 8 }));
      await pass(6000);

      expect(heading("Review and import")).not.toBeNull();
      expect(screen.queryByText(STOPPED)).toBeNull();
    },
  );

  it("says nothing about a file that the browser could no longer read", async () => {
    const file = csv();
    vi.spyOn(file, "slice").mockImplementation(() => {
      throw new DOMException("changed", "NotReadableError");
    });
    server.shows(checking(true));
    await openReview(server);
    await replaceFile();
    await give(file);
    server.shows(importWith({ new: 4 }, { revision: 8 }));
    await pass(6000);

    expect(heading("Review and import")).not.toBeNull();
    expect(screen.queryByText(STOPPED)).toBeNull();
  });

  it("speaks again of a file that is sent once more from the start", async () => {
    server.shows(checking(true));
    await openReview(server);
    await replaceFile();
    server.on("PUT file", () => refuse("upload_out_of_date"));
    await give(csv());
    server.on("PUT file", () => uploadOf(0));
    await press(button("Send it again from the start"));
    server.shows(importWith({ new: 4 }, { revision: 8 }));
    await pass(6000);

    expect(screen.getByText(STOPPED)).toBeDefined();
  });

  it("says that the second file was stopped when the first had already arrived", async () => {
    let started = 0;
    const first = Promise.withResolvers<Response>();
    server.shows(importWith({ new: 4 }));
    server.on("POST file", () => {
      started += 1;

      return uploadOf(0, started === 1 ? UPLOAD : SECOND);
    });
    server.on("DELETE file", async ({ query }) =>
      query.uploadId === UPLOAD
        ? await first.promise
        : refuse("changed_elsewhere"),
    );
    await openReview(server);
    await replaceFile();
    await give(csv("first.csv"));
    await give(csv("second.csv"));
    server.shows(
      draft(readFile({ id: UPLOAD, name: "first.csv" }), { revision: 8 }),
    );
    first.resolve(refuse("changed_elsewhere"));
    await pass();

    expect(screen.getByText("first.csv")).toBeDefined();
    expect(
      screen.getByText(
        "Your first file had already arrived, so we stopped sending the second one.",
      ),
    ).toBeDefined();
    expect(alerts()).toHaveLength(1);
    expect(
      server.askedFor("DELETE file").map(({ query }) => query.uploadId),
    ).toEqual([UPLOAD, SECOND]);
  });
});

describe("#2558 another step is opened while a file is being sent", () => {
  it("stops at the server and says so on the step that opens", async () => {
    server.shows(importWith({ new: 4 }));
    await openReview(server);
    await replaceFile();
    await give(csv());
    expect(
      screen.getByText(
        /sent\. Stay on this step until your file has arrived\.$/,
      ),
    ).toBeDefined();
    await press(button(/^Columns/));

    expect(heading("Confirm your columns")).not.toBeNull();
    expect(screen.getByText(CANCELLED)).toBeDefined();
    expect(server.askedFor("DELETE file").map(({ query }) => query)).toEqual([
      { uploadId: UPLOAD },
    ]);
    expect(hasUnsavedWork()).toBe(false);

    await press(button(/^Review and import/));
    expect(screen.queryByText(CANCELLED)).toBeNull();

    server.shows(importWith({ new: 4 }, { revision: 8 }));
    await readAgain();
    expect(alerts()).toEqual([]);
  });

  it("says nothing when no file was being sent", async () => {
    server.shows(importWith({ new: 4 }));
    await openReview(server);
    await replaceFile();
    await press(button(/^Columns/));

    expect(alerts()).toEqual([]);
    expect(server.askedFor("DELETE file")).toEqual([]);
  });

  it("goes on sending when the person presses the step they are on", async () => {
    server.shows(draft(null));
    await openReview(server);
    await give(csv());
    await press(button(/^File/));

    expect(screen.getByRole("progressbar")).toBeDefined();
    expect(server.askedFor("DELETE file")).toEqual([]);
    expect(hasUnsavedWork()).toBe(true);

    server.shows(draft(readFile(), { revision: 8 }));
    await readAgain();
    expect(screen.getByText(STOPPED)).toBeDefined();
  });
});

describe("#2566 a colleague discards the draft while a file is being sent", () => {
  const WHEN = "July 31, 2026 at 12:00 PM UTC";

  const discards = (address: string, code: OutcomeCode) => {
    server.on(address, () => {
      server.shows(
        draft(null, {
          revision: 8,
          status: { code: "discarded", label: "Discarded" },
          prepared: null,
          discard: { state: "manual", when: WHEN, relative: null, rows: 5 },
          history: [
            {
              revision: 8,
              who: "Maria Santos",
              did: DONE_WORDS.draft_discarded,
              when: WHEN,
              at: "2026-07-31T12:00:00.000Z",
            },
          ],
        }),
      );

      return refuse(code);
    });
  };

  beforeEach(async () => {
    server.shows(mapped());
    await openReview(server);
    await replaceFile();
  });

  it.each([
    ["PUT file", "changed_elsewhere"],
    ["PUT file", "import_not_found"],
    ["POST file", "changed_elsewhere"],
    ["POST file", "import_not_found"],
  ] as const)(
    "shows who discarded it and when after %s was refused with %s",
    async (address, code) => {
      discards(address, code);
      await give(csv());
      await pass();

      expect(document.activeElement).toBe(heading("Draft discarded"));
      expect(screen.getByText(`Discarded on ${WHEN}`)).toBeDefined();
      expect(screen.getByRole("listitem").textContent).toBe(
        `Maria Santos: Discarded the draft${WHEN}`,
      );
      expect(alerts()).toEqual([]);
      expect(hasUnsavedWork()).toBe(false);
      expect(server.askedFor(address)).toHaveLength(1);
    },
  );

  it("shows it to a person who cancels the file", async () => {
    await give(csv());
    discards("DELETE file", "changed_elsewhere");
    await press(button("Cancel"));
    await pass();

    expect(document.activeElement).toBe(heading("Draft discarded"));
    expect(alerts()).toEqual([]);
  });

  it("shows nothing of an import that can't be found any more", async () => {
    server.on("PUT file", () => {
      server.on("GET", () => refuse("import_not_found"));

      return refuse("import_not_found");
    });
    await give(csv());
    await pass();

    expect(heading("Choose your file")).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(screen.getByText("We couldn't find this import.")).toBeDefined();
    expect(alerts()).toHaveLength(1);
  });
});

describe("#2558 the server can't take the file for a while", () => {
  const html = (status: number) => () =>
    new Response("<html>gateway</html>", { status });

  beforeEach(async () => {
    server.shows(draft(null));
    await openReview(server);
  });

  it.each([
    ["502 with HTML", html(502)],
    ["503 of our own", () => refuse("switch_unreadable")],
    ["408 without our body", html(408)],
  ])("speaks of no lost connection after a %s", async (_name, reply) => {
    server.on("PUT file", reply);
    await give(csv());
    expect(screen.getByText(CANT_SEND)).toBeDefined();
    await pass(120_000);

    expect(screen.getAllByText(NOT_SENT)).not.toEqual([]);
    expect(server.askedFor("PUT file")).toHaveLength(7);
    expect(server.spoken.join(" ")).not.toMatch(/connection|online/u);
  });

  it.each([413, 429, 403, 404])(
    "takes a %i without a readable body for a refusal at once",
    async (status) => {
      server.on("PUT file", html(status));
      await give(csv());

      expect(screen.getByText("We couldn't do this.")).toBeDefined();
      expect(button("Continue sending")).toBeDefined();
      expect(server.askedFor("PUT file")).toHaveLength(1);
    },
  );

  it("takes a refused start without a readable body for a refusal too", async () => {
    server.on("POST file", html(403));
    await give(csv());

    expect(screen.getByText("We couldn't do this.")).toBeDefined();
    expect(server.askedFor("POST file")).toHaveLength(1);
  });

  it("asks to sign in again after a 401 without a readable body", async () => {
    server.on("PUT file", html(401));
    await give(csv());

    expect(screen.getByText("You're signed out. Sign in again.")).toBeDefined();
  });

  it("speaks of the connection only while the device is offline", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    server.on("PUT file", html(502));
    await give(csv());
    expect(
      screen.getByText(
        "We lost the connection. Sending goes on by itself when it's back.",
      ),
    ).toBeDefined();

    online.mockReturnValue(true);
    globalThis.dispatchEvent(new Event("online"));
    await pass();
    expect(screen.getByText(CANT_SEND)).toBeDefined();
  });

  it("speaks of the connection when the device is offline at the last try", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    server.on("PUT file", () => {
      online.mockReturnValue(server.askedFor("PUT file").length < 7);

      return new Response(null, { status: 502 });
    });
    await give(csv());
    await pass(120_000);

    expect(
      screen.getAllByText(
        "We lost the connection for too long. Continue when you're online again.",
      ),
    ).not.toEqual([]);
  });

  it("goes on after a request that never answers", async () => {
    vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      const late = new AbortController();
      setTimeout(() => {
        late.abort();
      }, milliseconds);

      return late.signal;
    });
    const fetched = vi.mocked(globalThis.fetch);
    const reply = fetched.getMockImplementation();
    let sleeping = true;
    fetched.mockImplementation(async (input, init) => {
      if (init?.method !== "PUT" || !sleeping) {
        return reply === undefined ? await never() : await reply(input, init);
      }

      sleeping = false;

      return await new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          reject(new DOMException("late", "TimeoutError"));
        });
      });
    });
    await give(csv());
    await pass(119_000);
    expect(server.askedFor("PUT file")).toHaveLength(0);
    await pass(2000);

    expect(server.askedFor("POST file")).toHaveLength(1);
    expect(server.askedFor("PUT file")).toHaveLength(1);
    expect(server.askedFor("PUT part")).toHaveLength(1);
  });
});

describe("#2558 files of several types at once", () => {
  const photo = () => new File(["a"], "photo.png", { type: "image/png" });

  beforeEach(async () => {
    server.shows(draft(null));
    await openReview(server);
  });

  it.each([
    ["a photo first", () => [photo(), csv()]],
    ["a photo last", () => [csv(), photo()]],
    ["a photo and two files", () => [photo(), csv(), csv("two.csv")]],
    ["two photos", () => [photo(), photo()]],
  ])("says that it takes one at a time: %s", async (_name, files) => {
    await give(...files());

    expect(screen.getByText("We take one file at a time.")).toBeDefined();
    expect(screen.queryByText(/^We can't read this type/u)).toBeNull();
  });

  it("speaks of the type again when only a photo is chosen later", async () => {
    await give(csv());
    await give(photo());

    expect(screen.getByText(/^We can't read this type/u)).toBeDefined();
  });
});

describe("#2558 the first rows of a file", () => {
  const radios = () =>
    within(
      screen.getByRole("radiogroup", { name: "What separates the values?" }),
    ).getAllByRole("radio");

  it("offers the separators whenever the server says that another one can help", async () => {
    server.shows(
      draft(
        readFile({
          state: "separator_needed",
          advice: FILE_STATE_WORDS.tooMuch,
          otherSeparator: true,
          separator: null,
          summary: null,
        }),
      ),
    );
    server.on("GET file", () => refuse("file_not_readable"));
    await openReview(server);

    expect(radios()).toHaveLength(3);
  });

  it("says why the first rows of a file that was read can't be shown", async () => {
    server.shows(draft(readFile()));
    server.on("GET file", () => refuse("file_over_limits"));
    await openReview(server);

    expect(alerts()).toHaveLength(1);
    expect(radios()).toHaveLength(3);
  });

  it("says once why a read stopped", async () => {
    server.shows(
      draft(
        readFile({
          state: "stopped",
          advice: FILE_STATE_WORDS.tooMuch,
          otherSeparator: true,
          summary: null,
        }),
      ),
    );
    server.on("GET file", () => refuse("file_over_limits"));
    await openReview(server);

    expect(alerts()).toHaveLength(1);
    expect(screen.getByText(FILE_STATE_WORDS.tooMuch.happened)).toBeDefined();
  });

  it("shows no rows of the former separator while the new ones load", async () => {
    server.shows(draft(readFile()));
    await openReview(server);
    server.on("GET file", never);
    const semicolon = screen.getByRole("radio", { name: "Semicolon" });
    semicolon.focus();
    fireEvent.click(semicolon);
    await pass();

    expect(screen.queryByText("First name | Email")).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Read the file with this separator",
      }),
    ).toBeNull();
    expect(
      screen.getByRole("status", { name: "Loading this import…" }),
    ).toBeDefined();
    expect(document.activeElement).toBe(semicolon);
    expect(semicolon.isConnected).toBe(true);

    fireEvent.click(screen.getByRole("radio", { name: "Comma" }));
    await pass();
    expect(screen.queryByRole("radio", { name: "Row 1" })).toBeNull();
  });

  it("saves nothing while the first rows load", async () => {
    server.shows(mapped());
    server.on("GET file", never);
    await openReview(server);
    await press(button(/^File/));
    const form = radios()[0]?.closest("form");
    expect(form).toBeDefined();
    fireEvent.submit(form ?? document.body);
    await pass();

    expect(server.askedFor("POST header-row")).toEqual([]);
    expect(
      screen.queryByText("Choose the row that names your columns."),
    ).toBeNull();
  });

  it("counts the rows below by place, not by number", async () => {
    server.shows(draft(readFile()));
    server.on("GET file", () =>
      startWith(
        { row: 3, cells: ["Export"], count: 1 },
        { row: 5, cells: ["First name", "Email"], count: 2 },
      ),
    );
    await openReview(server);
    fireEvent.click(screen.getByRole("radio", { name: "Row 5" }));
    await pass();

    expect(screen.getByText("3 rows to add below this row.")).toBeDefined();
  });

  it("keeps the focus on the page after Try again for the first rows", async () => {
    const down = () => new Response(null, { status: 503 });
    server.shows(draft(readFile()));
    server.on("GET file", down);
    await openReview(server);
    await pass(10_000);
    server.on("GET file", () =>
      startWith({ row: 1, cells: ["Email"], count: 1 }),
    );
    await press(button("Try again"));
    await pass();

    expect(screen.getByRole("radio", { name: "Row 1" })).toBeDefined();
    expect(document.activeElement).toBe(
      heading("Which row names your columns?"),
    );
  });

  it("keeps the focus on the page after Try again for the import", async () => {
    server.on("GET", () => new Response(null, { status: 503 }));
    await openReview(server);
    await pass(10_000);
    const slow = Promise.withResolvers<Response>();
    server.on("GET", async () => await slow.promise);
    await press(button("Try again"));
    slow.resolve(answer(draft(null)));
    await pass();

    expect(document.activeElement).toBe(heading("Choose your file"));
  });
});

describe("#2558 values are hidden over a list that is there", () => {
  const hide = async (shown: ImportAnswer) => {
    server.shows({ ...shown, hidden: true, name: null });
    await readAgain();
  };

  it("shows no row of the former answer on Review", async () => {
    const shown = importWith({ new: 1 });
    server.shows(shown);
    await openReview(server, "?group=new");
    expect(screen.getByText("row2@example.org")).toBeDefined();
    server.on("GET rows", never);
    await hide(shown);

    expect(heading("Row 2")).toBeNull();
  });

  it("shows no row of the former answer in the results", async () => {
    const shown = importWith(
      { new: 1 },
      { confirmed: true, outcomes: { ...NO_OUTCOMES, notWritten: 1 } },
    );

    server.shows(shown);
    server.on("GET outcomes", () =>
      answer({
        rows: [
          { row: 2, happened: "A former answer.", nextStep: null, notes: [] },
        ],
        nextAfterRow: null,
        notOpen: null,
      }),
    );
    await openReview(server);
    expect(screen.getByText("A former answer.")).toBeDefined();
    server.on("GET outcomes", never);
    await hide(shown);

    expect(screen.queryByText("A former answer.")).toBeNull();
  });
});
