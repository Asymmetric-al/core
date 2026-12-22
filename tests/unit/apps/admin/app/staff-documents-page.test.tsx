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

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

import StaffDocumentsPage from "../../../../../apps/admin/app/(app)/staff-documents/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const ROUTE = "/api/admin/staff-documents";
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

const reply = vi.fn<(call: Request) => Response | Promise<Response>>();
let calls: Request[] = [];
let client: QueryClient;

const written = () => calls.filter((call) => call.method !== "GET");

const summaryOf = (call: Request) =>
  `${call.method} ${call.url.replace("http://localhost:3000", "")}`;

beforeEach(() => {
  calls = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  reply.mockReset().mockImplementation((call) => {
    if (call.method === "GET") {
      return Response.json({ documents: [DOCUMENT] });
    }

    if (call.url.endsWith(ROUTE)) {
      return Response.json(
        { fileId: ADDED, uploadUrl: SIGNED },
        { status: 201 },
      );
    }

    return call.method === "DELETE"
      ? new Response(null, { status: 204 })
      : Response.json({ fileId: ADDED }, { status: 201 });
  });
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
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: user.id,
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: user.email,
          role: "admin",
          capabilities: ["admin.dashboard.access", ...capabilities],
        })}
      >
        <StaffDocumentsPage />
      </MCProvider>
    </QueryClientProvider>,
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
  fireEvent.click(within(dialog).getByRole("button", { name: "Add document" }));

  return dialog;
}

const pdf = () =>
  new File(["%PDF-1.7 x %%EOF"], "handbook.pdf", { type: "application/pdf" });

describe("staff documents, for staff", () => {
  it("lists each document with a download, and offers no change", async () => {
    show();

    const list = await screen.findByRole("list", { name: "Staff documents" });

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
});

describe("staff documents, for an administrator", () => {
  it("stores the file at the address Core issued, then names it", async () => {
    show("people.manage_members");
    await chooseFile(pdf());

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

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
    expect(upload?.headers.has("x-asym-tenant")).toBe(false);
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
  ])("sends nothing for %s", async (_label, file, message) => {
    show("people.manage_members");
    const dialog = await chooseFile(file());

    expect((await within(dialog).findByRole("alert")).textContent).toMatch(
      message,
    );
    expect(written()).toEqual([]);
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
    expect(
      within(dialog)
        .getByRole("button", { name: "Add document" })
        .hasAttribute("disabled"),
    ).toBe(false);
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
    fireEvent.click(
      await screen.findByRole("button", { name: "Remove Travel policy" }),
    );

    const dialog = await screen.findByRole("alertdialog");

    expect(written()).toEqual([]);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove document" }),
    );

    await waitFor(() => {
      expect(written().map(summaryOf)).toEqual([`DELETE ${ROUTE}/${FILE}`]);
    });
  });
});
