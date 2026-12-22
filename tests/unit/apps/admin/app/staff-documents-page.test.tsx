// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DocumentScopeProvider } from "@asym/database/document-scope";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

import StaffDocumentsPage from "../../../../../apps/admin/app/(app)/staff-documents/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const ROUTE = "/api/admin/staff-documents";
const TENANT = "11111111-1111-4111-8111-111111111111";
const ASSIGNMENT = "44444444-4444-4444-8444-444444444444";
const FILE = "22222222-2222-4222-8222-222222222222";
const ADDED = "33333333-3333-4333-8333-333333333333";
const SIGNED = "https://files.example.test/upload/sign/x?token=once";

const DOCUMENT = {
  fileId: FILE,
  title: "Travel policy",
  contentType: "application/pdf",
  byteSize: 2048,
  addedAt: "2026-12-01T12:00:00Z",
};

const NAME_REFUSED = "This file name can’t be used. Rename the file.";
const TITLE_REFUSED = "Enter a title of 1 to 160 characters, on one line.";

const reply = vi.fn<(call: Request) => Response | Promise<Response>>();
let calls: Request[] = [];
let client: QueryClient;

const written = () => calls.filter((call) => call.method !== "GET");

const summaryOf = (call: Request) =>
  `${call.method} ${call.url.replace("http://localhost:3000", "")}`;

const listLoads = () => calls.filter((call) => call.method === "GET").length;

function usualReply(call: Request) {
  if (call.method === "GET") {
    return Response.json({ documents: [DOCUMENT] });
  }

  if (call.url.endsWith(ROUTE)) {
    return Response.json({ fileId: ADDED, uploadUrl: SIGNED }, { status: 201 });
  }

  return call.method === "DELETE"
    ? new Response(null, { status: 204 })
    : Response.json({ fileId: ADDED }, { status: 201 });
}

const unlessAsked =
  (
    matches: (call: Request) => boolean,
    answer: () => Response | Promise<Response>,
  ) =>
  (call: Request) =>
    matches(call) ? answer() : usualReply(call);

const lost = () => {
  throw new TypeError("Failed to fetch");
};

const isFinish = (call: Request) =>
  call.method === "POST" && call.url.endsWith(ADDED);

const isRemoval = (call: Request) => call.method === "DELETE";
const isList = (call: Request) => call.method === "GET";

beforeEach(() => {
  window.history.replaceState(null, "", "/acme/staff-documents");
  calls = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  reply.mockReset().mockImplementation(usualReply);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function show(...capabilities: string[]) {
  const user = { id: "staff", email: "staff@example.test" };

  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const call = new Request(new URL(input, "http://localhost:3000"), init);

    if (call.url.endsWith("/api/auth/session")) {
      return Response.json({ user });
    }

    calls.push(call.clone());

    return await reply(call);
  });

  render(
    <DocumentScopeProvider
      scope={{
        userId: user.id,
        tenantId: TENANT,
        assignmentId: ASSIGNMENT,
        addressPrefix: "/acme",
      }}
    >
      <QueryClientProvider client={client}>
        <MCProvider
          initialState={createMCBootstrapState({
            userId: user.id,
            tenantId: TENANT,
            email: user.email,
            role: "admin",
            capabilities: ["admin.dashboard.access", ...capabilities],
          })}
        >
          <StaffDocumentsPage />
        </MCProvider>
      </QueryClientProvider>
    </DocumentScopeProvider>,
  );
}

async function chooseFile(file: File, title = "Handbook") {
  fireEvent.click(await screen.findByRole("button", { name: "Add document" }));

  const dialog = await screen.findByRole("dialog");

  fireEvent.change(within(dialog).getByLabelText("File"), {
    target: { files: [file] },
  });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Title" }), {
    target: { value: title },
  });
  addButton(dialog).focus();
  fireEvent.click(addButton(dialog));

  return dialog;
}

const addButton = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Add document" });

async function askToRemove() {
  const opener = await screen.findByRole("button", {
    name: "Remove Travel policy",
  });

  opener.focus();
  fireEvent.click(opener);

  const dialog = await screen.findByRole("alertdialog");

  const confirm = within(dialog).getByRole("button", {
    name: "Remove document",
  });

  return { opener, dialog, confirm };
}

function describedBy(field: HTMLElement) {
  return (field.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent)
    .join(" ");
}

const dialogsClose = async () => {
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
};

const listHeading = () => screen.getByRole("heading", { name: "Documents" });

const pdf = () =>
  new File(["%PDF-1.7 x %%EOF"], "handbook.pdf", { type: "application/pdf" });

describe("staff documents, for staff", () => {
  it("lists each document with a download, and offers no change", async () => {
    show();

    const list = await screen.findByRole("list", { name: "Staff documents" });

    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list.textContent).toContain("Travel policy");
    expect(list.textContent).toContain("2.0 KB");
    expect(
      screen.getByRole("button", { name: "Download Travel policy" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /add document/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^remove/i })).toBeNull();
  });

  it("says when there are no documents, and lets a failed load be tried again", async () => {
    reply.mockResolvedValueOnce(
      Response.json({ error: "no" }, { status: 500 }),
    );
    show();

    expect((await screen.findByRole("alert")).textContent).toContain(
      "didn’t load",
    );

    reply.mockResolvedValueOnce(Response.json({ documents: [] }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await expect(screen.findByText("No documents yet")).resolves.toBeTruthy();
  });

  it("says that the list may be old when a refresh fails, and keeps showing it", async () => {
    show();
    await screen.findByRole("list", { name: "Staff documents" });

    reply.mockImplementation(
      unlessAsked(isList, () => Response.json({}, { status: 503 })),
    );
    await client.invalidateQueries();

    const alert = await screen.findByRole("alert");
    const list = screen.getByRole("list", { name: "Staff documents" });

    expect(alert.textContent).toContain("may be out of date");
    expect(alert.compareDocumentPosition(list)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(list.textContent).toContain("Travel policy");

    reply.mockImplementation(usualReply);

    const again = within(alert).getByRole("button", { name: "Try again" });
    again.focus();
    fireEvent.click(again);

    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
    });
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("staff documents, for an administrator", () => {
  it("stores the file at the address Core issued, then names it", async () => {
    show("people.manage_members");
    await chooseFile(pdf());

    await dialogsClose();

    const [start, upload, finish] = written();

    expect(written().map(summaryOf)).toEqual([
      `POST ${ROUTE}`,
      `PUT ${SIGNED}`,
      `POST ${ROUTE}/${ADDED}`,
    ]);
    await expect(start?.json()).resolves.toEqual({
      fileName: "handbook.pdf",
      contentType: "application/pdf",
      byteSize: 16,
    });
    await expect(upload?.text()).resolves.toBe("%PDF-1.7 x %%EOF");
    expect(upload?.headers.get("content-type")).toBe("application/pdf");
    expect(start?.headers.get("x-asym-tenant")).toBe(TENANT);
    expect(finish?.headers.get("x-asym-assignment")).toBe(ASSIGNMENT);
    expect([...(upload?.headers.keys() ?? [])]).toEqual(["content-type"]);
    expect(upload?.credentials).toBe("omit");
    await expect(finish?.json()).resolves.toEqual({ title: "Handbook" });
  });

  it.each([
    [
      "a web page",
      () => new File(["<p>"], "page.html", { type: "text/html" }),
      /PDF, JPEG or PNG/,
    ],
    [
      "an empty file",
      () => new File([], "empty.pdf", { type: "application/pdf" }),
      /empty/,
    ],
    [
      "a file over 15 MB",
      () =>
        new File([new Uint8Array(15 * 1024 * 1024 + 1)], "big.pdf", {
          type: "application/pdf",
        }),
      /15 MB/,
    ],
    [
      "a file with a very long name",
      () =>
        new File(["%PDF-"], `${"a".repeat(252)}.pdf`, {
          type: "application/pdf",
        }),
      NAME_REFUSED,
    ],
    [
      "a file with a line break in its name",
      () => new File(["%PDF-"], "a\nb.pdf", { type: "application/pdf" }),
      NAME_REFUSED,
    ],
  ])(
    "sends nothing for %s, and says so at the file field",
    async (_label, file, message) => {
      show("people.manage_members");
      const dialog = await chooseFile(file());

      expect((await within(dialog).findByRole("alert")).textContent).toMatch(
        message,
      );

      const field = within(dialog).getByLabelText("File");
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(describedBy(field)).toMatch(message);
      expect(describedBy(field)).toContain("up to 15 MB");
      expect(written()).toEqual([]);
    },
  );

  it.each([
    ["no title", "  "],
    ["a title with a control character", "Hand\tbook"],
    ["a title over 160 characters", "a".repeat(161)],
  ])(
    "sends nothing for %s, and says so at the title field",
    async (_label, title) => {
      show("people.manage_members");
      const dialog = await chooseFile(pdf(), title);
      await within(dialog).findByRole("alert");

      const field = within(dialog).getByRole("textbox", { name: "Title" });
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(describedBy(field)).toBe(TITLE_REFUSED);
      expect(
        within(dialog).getByLabelText("File").getAttribute("aria-invalid"),
      ).toBeNull();
      expect(written()).toEqual([]);
    },
  );

  it.each(["ftp://files.example.test/x", "data:text/plain,x", "blob:x"])(
    "sends no file to %s",
    async (uploadUrl) => {
      reply.mockImplementation(
        unlessAsked(
          (call) => call.url.endsWith(ROUTE) && call.method === "POST",
          () => Response.json({ fileId: ADDED, uploadUrl }, { status: 201 }),
        ),
      );
      show("people.manage_members");
      const dialog = await chooseFile(pdf());

      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        "Something went wrong. Try again.",
      );
      expect(written().map(({ method }) => method)).toEqual(["POST"]);
    },
  );

  it("adds a file once when the last answer was lost, and refreshes the list", async () => {
    show("people.manage_members");
    await screen.findByRole("list", { name: "Staff documents" });
    reply.mockImplementation(unlessAsked(isFinish, lost));

    const loads = listLoads();
    const dialog = await chooseFile(pdf());

    await within(dialog).findByRole("alert");
    await waitFor(() => {
      expect(listLoads()).toBe(loads + 1);
    });

    reply.mockImplementation(usualReply);
    fireEvent.click(addButton(dialog));
    await dialogsClose();

    expect(written().map(summaryOf)).toEqual([
      `POST ${ROUTE}`,
      `PUT ${SIGNED}`,
      `POST ${ROUTE}/${ADDED}`,
      `POST ${ROUTE}/${ADDED}`,
    ]);
  });

  it("says that a document is already in the list when its retry has another title, and adds no second one", async () => {
    const message = "This document is already in the list.";

    show("people.manage_members");
    await screen.findByRole("list", { name: "Staff documents" });
    reply.mockImplementation(unlessAsked(isFinish, lost));

    const dialog = await chooseFile(pdf());

    await within(dialog).findByRole("alert");
    reply.mockImplementation(
      unlessAsked(isFinish, () =>
        Response.json(
          { error: message, code: "already_added" },
          { status: 409 },
        ),
      ),
    );
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Title" }), {
      target: { value: "Staff handbook" },
    });
    fireEvent.click(addButton(dialog));

    await waitFor(() => {
      expect(within(dialog).getByRole("alert").textContent).toBe(message);
    });

    fireEvent.click(addButton(dialog));
    await waitFor(() => {
      expect(written()).toHaveLength(5);
    });

    expect(written().map(({ method }) => method)).toEqual([
      "POST",
      "PUT",
      "POST",
      "POST",
      "POST",
    ]);
    expect(
      new Set(
        written()
          .slice(2)
          .map(({ url }) => url),
      ).size,
    ).toBe(1);
  });

  it("sends the file again after Core refused the first one", async () => {
    show("people.manage_members");
    await screen.findByRole("list", { name: "Staff documents" });
    reply.mockImplementation(
      unlessAsked(isFinish, () =>
        Response.json({ error: "Upload it again." }, { status: 409 }),
      ),
    );

    const dialog = await chooseFile(pdf());

    await within(dialog).findByRole("alert");
    reply.mockImplementation(usualReply);
    fireEvent.click(addButton(dialog));
    await dialogsClose();

    expect(written().map(({ method }) => method)).toEqual([
      "POST",
      "PUT",
      "POST",
      "POST",
      "PUT",
      "POST",
    ]);
  });

  it("keeps the focus on the button while it works, says what it does, and does it once", async () => {
    const waiting = Promise.withResolvers<Response>();
    reply.mockImplementation(unlessAsked(isFinish, () => waiting.promise));
    show("people.manage_members");

    const dialog = await chooseFile(pdf());
    const button = addButton(dialog);

    await waitFor(() => {
      expect(written()).toHaveLength(3);
    });
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(within(dialog).getByRole("status").textContent).toBe(
      "Adding the document…",
    );

    const form = button.closest("form");

    if (!form) {
      throw new Error("Expected a form");
    }

    fireEvent.submit(form);
    waiting.resolve(Response.json({ fileId: ADDED }, { status: 201 }));
    await dialogsClose();
    expect(written()).toHaveLength(3);
  });

  it("gives the focus back to the button that opened the dialog", async () => {
    show("people.manage_members");

    const opener = await screen.findByRole("button", { name: "Add document" });
    opener.focus();
    fireEvent.click(opener);

    const adding = await screen.findByRole("dialog");
    fireEvent.click(within(adding).getByRole("button", { name: "Cancel" }));
    await dialogsClose();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Add document" }),
      );
    });

    const removal = await askToRemove();
    fireEvent.click(
      within(removal.dialog).getByRole("button", { name: "Cancel" }),
    );
    await dialogsClose();
    await waitFor(() => {
      expect(document.activeElement).toBe(removal.opener);
    });
  });

  it("keeps the dialog open and shows why Core refused the content", async () => {
    show("people.manage_members");
    await screen.findByRole("list", { name: "Staff documents" });
    reply.mockImplementation((call) =>
      call.url.endsWith(ADDED)
        ? Response.json(
            { error: "The content of this file does not match its type." },
            { status: 422 },
          )
        : Response.json({ fileId: ADDED, uploadUrl: SIGNED }, { status: 201 }),
    );

    const dialog = await chooseFile(pdf());

    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "does not match its type",
    );
    expect(addButton(dialog).getAttribute("aria-disabled")).not.toBe("true");
  });

  it("does not name a file that Storage refused", async () => {
    show("people.manage_members");
    await screen.findByRole("list", { name: "Staff documents" });
    reply.mockImplementation((call) =>
      call.method === "PUT"
        ? new Response("no", { status: 400 })
        : Response.json({ fileId: ADDED, uploadUrl: SIGNED }, { status: 201 }),
    );

    const dialog = await chooseFile(pdf());

    await within(dialog).findByRole("alert");
    expect(written().map(({ method }) => method)).toEqual(["POST", "PUT"]);
  });

  it("removes a document only after a confirmation", async () => {
    show("people.manage_members");
    const { confirm } = await askToRemove();

    expect(written()).toEqual([]);
    reply.mockImplementation(
      unlessAsked(isList, () => Response.json({ documents: [] })),
    );
    confirm.focus();
    fireEvent.click(confirm);
    await dialogsClose();

    expect(written().map(summaryOf)).toEqual([`DELETE ${ROUTE}/${FILE}`]);
    await screen.findByText("No documents yet");
    await waitFor(() => {
      expect(document.activeElement).toBe(listHeading());
    });
  });

  it("keeps the focus when the list refreshes only after the dialog closed", async () => {
    show("people.manage_members");
    const { confirm } = await askToRemove();
    const refresh = Promise.withResolvers<Response>();

    reply.mockImplementation(unlessAsked(isList, () => refresh.promise));
    confirm.focus();
    fireEvent.click(confirm);
    await dialogsClose();
    await waitFor(() => {
      expect(document.activeElement).toBe(listHeading());
    });

    refresh.resolve(Response.json({ documents: [] }));
    await screen.findByText("No documents yet");
    expect(document.activeElement).toBe(listHeading());
  });

  it("finishes a removal whose answer was lost, without calling it a failure", async () => {
    show("people.manage_members");
    const { dialog, confirm } = await askToRemove();
    reply.mockImplementation((call) => {
      if (isRemoval(call)) {
        return lost();
      }

      return Response.json({ documents: [] });
    });
    fireEvent.click(confirm);

    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Try again",
    );
    await waitFor(() => {
      expect(screen.queryByText("No documents yet")).not.toBeNull();
    });

    reply.mockImplementation((call) =>
      isRemoval(call)
        ? Response.json({ error: "File not found." }, { status: 404 })
        : Response.json({ documents: [] }),
    );
    fireEvent.click(confirm);
    await dialogsClose();
    expect(written()).toHaveLength(2);
  });
});
