// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import type { SealedCareCase } from "@asym/database/sealed-care";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { toast } from "sonner";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { SealedCaseView } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/sealed-case-view";
import { kept, NOTE, sealed as caseWithNotes } from "./sealed-care-fixture";

configure({ asyncUtilTimeout: 10_000 });

const CASE = "00000000-0000-4000-8000-0000000000c1";
const FILE = "00000000-0000-4000-8000-0000000000b1";
const UPLOAD = "00000000-0000-4000-8000-0000000000b2";
const PERSON = "00000000-0000-4000-8000-0000000000e1";
const AT = "2026-12-24T10:00:00.000Z";
const API = "/api/admin/member-care";
const FILES = `${API}/sealed-cases/${CASE}/files`;
const START = `POST ${API}/case-files`;
const ADD = `POST ${FILES}`;
const STORE = "https://files.example.test/upload/one";
const PUT = `PUT ${STORE}`;

const sealed: SealedCareCase = {
  id: CASE,
  personnel_id: "00000000-0000-4000-8000-0000000000d1",
  purpose: "Support after a loss",
  created_at: AT,
  closed_at: null,
  standing: "lead",
  can_take_over: false,
  awaits_review: false,
  emergency: null,
  people: [
    {
      user_id: PERSON,
      name: "Lee Lead",
      care_role: "lead",
      joined_at: AT,
      has_access: true,
      is_you: true,
    },
  ],
  emergency_people: [],
  entries: [],
  next_before_no: null,
};

const letter = {
  id: FILE,
  file_name: "Lantern-word letter.pdf",
  content_type: "application/pdf",
  byte_size: 2048,
  added_by_name: "Cam Counselor",
  added_at: AT,
};

const answers = new Map<string, () => Response | Promise<Response>>();
const sent = vi.fn<(call: string, body: unknown) => void>();

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  bfcacheId: "admin",
};

function answer(call: string, body: unknown, status = 200) {
  answers.set(call, () => Response.json(body, { status }));
}

function show() {
  render(
    <QueryProvider>
      <AppRouterContext.Provider value={router}>
        <SealedCaseView caseId={CASE} />
      </AppRouterContext.Provider>
    </QueryProvider>,
  );
}

const pdf = (name = "Letter from home.pdf", lastModified = Date.parse(AT)) =>
  new File(["%PDF-1.7 letter"], name, {
    type: "application/pdf",
    lastModified,
  });

const bytes = (text: string) => [...new TextEncoder().encode(text)];

function choose(file: File) {
  const input = document.querySelector('input[type="file"]');
  assert.instanceOf(input, HTMLInputElement);
  fireEvent.change(input, { target: { files: [file] } });
}

const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

const calls = () => sent.mock.calls.map(([call]) => call);

function expectDownloadWarning() {
  const files = within(screen.getByRole("region", { name: "Files" }));

  const warning = files.getByText(
    "Files are type checked, not scanned for viruses.",
  );

  const download = files.getByRole("button", {
    name: /^Download Lantern-word/,
  });

  expect(warning.compareDocumentPosition(download)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

async function openDialog() {
  show();
  await screen.findByText("No files yet.");
  press("Add a file");

  return await screen.findByRole("dialog");
}

async function sendWithoutAnswer(dialog: HTMLElement) {
  choose(pdf());

  for (const [turn, status] of [500, 401, 429].entries()) {
    answer(ADD, { error: "x" }, status);
    press("Add file");
    await waitFor(() => expect(calls()).toHaveLength(turn + 3));
    await within(dialog).findByRole("alert");
    await within(dialog).findByRole("button", { name: "Add file" });
  }
}

beforeEach(() => {
  getQueryClient().clear();
  answers.clear();
  sent.mockReset();
  answer(`GET ${API}/sealed-cases/${CASE}`, sealed);
  answer(`GET ${API}/sealed-cases/${CASE}/people`, { people: [] });
  answer(`GET ${API}/sealed-cases/${CASE}/intakes`, { items: [] });
  answer(`GET ${API}/directory/${sealed.personnel_id}`, {}, 404);
  answer(`GET ${FILES}`, { items: [], has_more: false, filesCanBeAdded: true });
  answer(START, { fileId: UPLOAD, uploadUrl: STORE }, 201);
  answers.set(PUT, () => new Response(null, { status: 200 }));
  answer(ADD, { file_id: UPLOAD }, 201);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${url}`;
    const found = answers.get(call);

    if (!found) {
      throw new Error(`Unexpected request ${call}`);
    }

    if (init?.method === "PUT") {
      sent(call, [...(await new Request(url, init).bytes())]);
    } else if (init?.method === "POST") {
      sent(call, JSON.parse(await new Response(init.body).text()));
    }

    return await found();
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the files of a sealed case (AL-2899)", () => {
  it.each([false, undefined])(
    "keeps downloads but offers no upload without permission to add (%s)",
    async (filesCanBeAdded) => {
      answer(`GET ${FILES}`, {
        items: [letter],
        has_more: false,
        filesCanBeAdded,
      });
      show();
      await screen.findByRole("button", {
        name: "Download Lantern-word letter.pdf",
      });
      expect(screen.queryByRole("button", { name: "Add a file" })).toBeNull();
      expect(screen.getByText(/can’t scan files for viruses/)).toBeDefined();
      expectDownloadWarning();
    },
  );

  it("lists what each file is and who added it, and loads more", async () => {
    answer(`GET ${FILES}`, { items: [letter], has_more: true });
    answer(`GET ${FILES}?${new URLSearchParams({ before: AT, id: FILE })}`, {
      items: [{ ...letter, id: UPLOAD, file_name: "Photo.png" }],
      has_more: false,
    });
    show();
    const files = await screen.findByRole("region", { name: "Files" });
    const row = await within(files).findByRole("listitem");
    expect(row.textContent).toContain("Lantern-word letter.pdf");
    expect(row.textContent).toContain(
      "PDF · 2.0 KB · Added by Cam Counselor on",
    );
    expect(files.textContent).toContain(
      "Only the people on this case can open them, unless somebody uses emergency access.",
    );
    press("Load more files");
    await within(files).findByText("Photo.png");
    expect(
      screen.queryByRole("button", { name: "Load more files" }),
    ).toBeNull();
  });

  it("downloads one file through its own address and refreshes the open log", async () => {
    const log = `GET ${API}/sealed-cases/${CASE}/log`;

    const entry = {
      id: PERSON,
      action: "case_started",
      actor_name: "Lee Lead",
      person_name: null,
      care_role: null,
      file_name: null,
      logged_at: AT,
    };

    answer(log, { items: [entry], has_more: false });
    answer(`GET ${FILES}`, {
      items: [letter],
      has_more: false,
      filesCanBeAdded: true,
    });
    answers.set(
      `GET ${API}/case-files/${FILE}`,
      () => new Response("%PDF-1.7 letter"),
    );
    const saved = vi.fn<(href: string, name: string) => void>();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL() {
          return "blob:letter";
        }

        static override revokeObjectURL = vi.fn();
      },
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function capture(this: HTMLAnchorElement) {
        saved(this.href, this.download);
      },
    );
    show();
    await screen.findByText("Lantern-word letter.pdf");
    expectDownloadWarning();
    press("Show the log");
    await screen.findByText("Lee Lead started this case");
    answer(log, {
      items: [
        {
          ...entry,
          id: FILE,
          action: "file_opened",
          file_name: letter.file_name,
        },
        entry,
      ],
      has_more: false,
    });
    press("Download Lantern-word letter.pdf");
    await waitFor(() =>
      expect(saved).toHaveBeenCalledWith(
        "blob:letter",
        "Lantern-word letter.pdf",
      ),
    );
    await screen.findByText(
      "Lee Lead opened the file “Lantern-word letter.pdf”",
    );
  });

  it.each([401, 403, 404])(
    "withdraws the case while rechecking a refused download (%i) without a tab change",
    async (status) => {
      const start = toast.getHistory().length;
      const read = `GET ${API}/sealed-cases/${CASE}`;
      answer(read, caseWithNotes);
      answer(`GET ${FILES}`, { items: [letter], has_more: false });
      answer(
        `GET ${API}/case-files/${FILE}`,
        { error: "File not found." },
        status,
      );
      show();
      await screen.findByText(NOTE);
      await screen.findByText(letter.file_name);
      const check = Promise.withResolvers<Response>();
      answers.set(read, () => check.promise);
      press("Download Lantern-word letter.pdf");
      await waitFor(() => expect(screen.queryByText(NOTE)).toBeNull());
      expect(document.body.textContent).not.toMatch(/Lantern-word|Lee Lead/);
      await waitFor(() => expect(kept()).not.toMatch(/Lantern-word|Lee Lead/));
      check.resolve(Response.json({ error: "Not found." }, { status: 404 }));
      await screen.findByText("This case is not available");
      expect(toast.getHistory().slice(start)).toMatchObject([
        {
          description:
            status === 401
              ? "Your session has ended. Sign in again, then try once more."
              : "You can’t open this file now. Reload the page.",
        },
      ]);
    },
  );

  it("says before the file is sent that nobody can remove it, then uploads and adds it", async () => {
    const dialog = await openDialog();
    expect(dialog.textContent).toContain(
      "Nobody can change or remove a file once it is added. Core checks its type and size, not whether it is safe to open.",
    );
    const file = pdf();
    choose(file);
    answer(`GET ${FILES}`, { items: [letter], has_more: false });
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.mock.calls).toEqual([
      [START, { contentType: "application/pdf", byteSize: file.size }],
      [PUT, bytes("%PDF-1.7 letter")],
      [ADD, { fileId: UPLOAD, fileName: "Letter from home.pdf" }],
    ]);
    await screen.findByText("Lantern-word letter.pdf");
  });

  it("asks for a file first, and sends nothing without one", async () => {
    const dialog = await openDialog();
    press("Add file");
    const problem = await within(dialog).findByText("Choose a file first.");
    expect(
      dialog.querySelector("fieldset")?.getAttribute("aria-describedby"),
    ).toBe(problem.id);
    expect(sent).not.toHaveBeenCalled();
  });

  it.each([
    {
      refused: "another type",
      file: new File(["<b>"], "page.html", { type: "text/html" }),
      words: "Choose one PDF, JPEG or PNG file.",
    },
    {
      refused: "a file over the limit",
      file: new File([new Uint8Array(15 * 1024 * 1024 + 1)], "big.pdf", {
        type: "application/pdf",
      }),
      words: "This file is larger than 15 MB.",
    },
    {
      refused: "an empty file",
      file: new File([], "empty.pdf", { type: "application/pdf" }),
      words: "This file is empty.",
    },
  ])("refuses $refused before anything is sent", async ({ file, words }) => {
    const dialog = await openDialog();
    choose(file);
    press("Add file");
    await waitFor(() => expect(dialog.textContent).toContain(words));
    expect(sent).not.toHaveBeenCalled();
  });

  it("adds the same upload when the last answer was lost and the person tries again", async () => {
    const dialog = await openDialog();
    choose(pdf());
    answer(ADD, { error: "x" }, 500);
    press("Add file");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Try again with the same file, and it is added only once.",
    );
    answer(ADD, { file_id: UPLOAD }, 201);
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls()).toEqual([START, PUT, ADD, ADD]);
  });

  it("keeps the unanswered upload through a temporary upload closure", async () => {
    const dialog = await openDialog();
    choose(pdf());
    answers.set(ADD, () => {
      throw new TypeError("Failed to fetch");
    });
    press("Add file");
    await within(dialog).findByText(/Try again with the same file/);

    answer(
      ADD,
      { code: "file_uploads_closed", error: "Uploads are off." },
      409,
    );
    answer(`GET ${FILES}`, {
      items: [],
      has_more: false,
      filesCanBeAdded: false,
    });
    press("Add file");
    await within(dialog).findByText("Uploads are off.");

    answer(ADD, { file_id: UPLOAD }, 201);
    answer(`GET ${FILES}`, {
      items: [],
      has_more: false,
      filesCanBeAdded: true,
    });
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls()).toEqual([START, PUT, ADD, ADD, ADD]);
  });

  it("does not queue an offline retry or retain the file for reconnect", async () => {
    const dialog = await openDialog();
    choose(pdf());
    answer(ADD, { error: "x" }, 500);
    press("Add file");
    await within(dialog).findByText(/Try again with the same file/);
    await waitFor(() =>
      expect(getQueryClient().getMutationCache().getAll()).toHaveLength(0),
    );
    answer(ADD, { file_id: UPLOAD }, 201);
    fireEvent(window, new Event("offline"));

    try {
      press("Add file");
      expect(getQueryClient().getMutationCache().getAll()).toHaveLength(0);
      await within(dialog).findByText(/Check your connection/);
      press("Cancel");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    } finally {
      fireEvent(window, new Event("online"));
    }

    await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
    expect(calls()).toEqual([START, PUT, ADD]);
    press("Add a file");
    await screen.findByRole("dialog");
    choose(pdf());
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls()).toEqual([START, PUT, ADD, ADD]);
  });

  it("knows the same file again when it is chosen once more after a lost answer", async () => {
    const dialog = await openDialog();
    await sendWithoutAnswer(dialog);
    choose(pdf());
    answer(ADD, { file_id: UPLOAD }, 201);
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls()).toEqual([START, PUT, ADD, ADD, ADD, ADD]);
    expect(sent).toHaveBeenLastCalledWith(ADD, {
      fileId: UPLOAD,
      fileName: "Letter from home.pdf",
    });
  });

  it("uploads different bytes with identical metadata and still retries the unanswered first file", async () => {
    const dialog = await openDialog();
    const original = pdf();

    const replacement = new File(["%PDF-1.7 report"], original.name, {
      type: original.type,
      lastModified: original.lastModified,
    });

    expect(replacement.size).toBe(original.size);
    choose(original);
    answer(ADD, { error: "x" }, 500);
    press("Add file");
    await within(dialog).findByRole("alert");

    const uploadUrl = "https://files.example.test/upload/two";
    answer(START, { fileId: FILE, uploadUrl }, 201);
    answers.set(`PUT ${uploadUrl}`, () => new Response(null));
    answer(ADD, { file_id: FILE }, 201);
    choose(replacement);
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    press("Add a file");
    await screen.findByRole("dialog");
    choose(pdf());
    answer(ADD, { file_id: UPLOAD }, 201);
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const metadata = { contentType: original.type, byteSize: original.size };
    expect(sent.mock.calls).toEqual([
      [START, metadata],
      [PUT, bytes("%PDF-1.7 letter")],
      [ADD, { fileId: UPLOAD, fileName: original.name }],
      [START, metadata],
      [`PUT ${uploadUrl}`, bytes("%PDF-1.7 report")],
      [ADD, { fileId: FILE, fileName: replacement.name }],
      [ADD, { fileId: UPLOAD, fileName: original.name }],
    ]);
  });

  it("keeps the unanswered upload when a replacement cannot be read", async () => {
    const dialog = await openDialog();
    await sendWithoutAnswer(dialog);
    const unreadable = pdf();
    vi.spyOn(unreadable, "arrayBuffer").mockRejectedValue(
      new DOMException("File unavailable", "NotReadableError"),
    );
    choose(unreadable);
    press("Add file");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "The file wasn’t uploaded, so nothing was added.",
    );
    expect(calls()).toEqual([START, PUT, ADD, ADD, ADD]);
    choose(pdf());
    answer(ADD, { file_id: UPLOAD }, 201);
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls()).toEqual([START, PUT, ADD, ADD, ADD, ADD]);
    expect(sent).toHaveBeenLastCalledWith(ADD, {
      fileId: UPLOAD,
      fileName: "Letter from home.pdf",
    });
  });

  it("knows the same file again in a new dialog even if its timestamp changed", async () => {
    await sendWithoutAnswer(await openDialog());
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    press("Add a file");
    await screen.findByRole("dialog");
    choose(pdf("Letter from home.pdf", 0));
    answer(ADD, { file_id: UPLOAD }, 201);
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls()).toEqual([START, PUT, ADD, ADD, ADD, ADD]);
  });

  it("uploads another file for itself after a lost answer", async () => {
    const dialog = await openDialog();
    choose(pdf());
    answer(ADD, { error: "x" }, 500);
    press("Add file");
    await within(dialog).findByRole("alert");
    choose(pdf("Another letter.pdf"));
    answer(ADD, { file_id: UPLOAD }, 201);
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls()).toEqual([START, PUT, ADD, START, PUT, ADD]);
  });

  it("sends one file once when the form is submitted twice at the same moment", async () => {
    const dialog = await openDialog();
    choose(pdf());
    const form = dialog.querySelector("form");
    assert.instanceOf(form, HTMLFormElement);
    act(() => {
      form.requestSubmit();
      form.requestSubmit();
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls()).toEqual([START, PUT, ADD]);
  });

  it("says that the case was closed while the file was on its way", async () => {
    const dialog = await openDialog();
    choose(pdf());
    answer(
      ADD,
      {
        error: "This case is closed. A lead can reopen it to add to it.",
        code: "SEALED_CARE_CLOSED",
      },
      409,
    );
    answer(`GET ${API}/sealed-cases/${CASE}`, { ...sealed, closed_at: AT });
    press("Add file");
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Add a file", hidden: true }),
      ).toBeNull(),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "This case is closed.",
    );
    expect(dialog.isConnected).toBe(true);
    answer(`GET ${API}/sealed-cases/${CASE}`, sealed);
    answer(ADD, { file_id: FILE }, 201);
    answer(START, { fileId: FILE, uploadUrl: STORE }, 201);
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls()).toEqual([START, PUT, ADD, START, PUT, ADD]);
  });

  it("asks for the list again after a refresh failed, and does not call it empty", async () => {
    show();
    await screen.findByText("No files yet.");
    answer(`GET ${FILES}`, { error: "x" }, 500);
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await screen.findByText("Couldn’t load the files. Try again.");
    expect(screen.queryByRole("button", { name: "Add a file" })).toBeNull();
    answer(`GET ${FILES}`, { items: [letter], has_more: false });
    const files = screen.getByRole("region", { name: "Files" });
    fireEvent.click(within(files).getByRole("button", { name: "Try again" }));
    await within(files).findByText("Lantern-word letter.pdf");
    expect(within(files).queryByText("No files yet.")).toBeNull();
  });

  it("uploads again after the upload was refused", async () => {
    const dialog = await openDialog();
    choose(pdf());
    answer(
      ADD,
      { error: "This upload has ended. Upload the file again." },
      409,
    );
    press("Add file");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "This upload has ended. Upload the file again.",
    );
    answer(ADD, { file_id: UPLOAD }, 201);
    press("Add file");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls()).toEqual([START, PUT, ADD, START, PUT, ADD]);
  });

  it.each(["offline", 503] as const)(
    "says nothing was added when starting the upload fails (%s)",
    async (failure) => {
      const dialog = await openDialog();
      choose(pdf());
      answers.set(START, () => {
        if (failure === "offline") {
          throw new TypeError("Failed to fetch");
        }

        return Response.json({ error: "Internal error" }, { status: failure });
      });
      press("Add file");
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        "The file wasn’t uploaded, so nothing was added.",
      );
      expect(calls()).toEqual([START]);
    },
  );

  it("keeps a specific refusal when starting the upload is forbidden", async () => {
    const dialog = await openDialog();
    choose(pdf());
    answer(
      START,
      { code: "file_uploads_closed", error: "Uploads are off." },
      409,
    );
    press("Add file");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Uploads are off.",
    );
    expect(calls()).toEqual([START]);
  });

  it("says that nothing was added when the upload did not arrive", async () => {
    const dialog = await openDialog();
    choose(pdf());
    answers.set(PUT, () => {
      throw new TypeError("Failed to fetch");
    });
    press("Add file");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "The file wasn’t uploaded, so nothing was added.",
    );
    expect(calls()).toEqual([START, PUT]);
  });

  it.each([
    { who: "a closed case", change: { closed_at: AT } },
    {
      who: "emergency access",
      change: {
        standing: "emergency" as const,
        emergency: {
          id: PERSON,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        },
      },
    },
  ])("lists files in $who and offers no way to add one", async ({ change }) => {
    answer(`GET ${API}/sealed-cases/${CASE}`, { ...sealed, ...change });
    answer(`GET ${FILES}`, { items: [letter], has_more: false });
    show();
    await screen.findByText("Lantern-word letter.pdf");
    expect(screen.queryByRole("button", { name: "Add a file" })).toBeNull();
    expectDownloadWarning();
  });

  it("takes the names of the files away when the case is refused", async () => {
    answer(`GET ${FILES}`, { items: [letter], has_more: false });
    show();
    await screen.findByText("Lantern-word letter.pdf");

    for (const part of ["", "/people", "/intakes", "/files"]) {
      answer(`GET ${API}/sealed-cases/${CASE}${part}`, { error: "x" }, 404);
    }

    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await screen.findByText("This case is not available");
    expect(document.body.textContent).not.toContain("Lantern-word");
    await waitFor(() =>
      expect(
        JSON.stringify(
          getQueryClient()
            .getQueryCache()
            .getAll()
            .map((query) => query.state.data ?? null),
        ),
      ).not.toContain("Lantern-word"),
    );
  });
});
