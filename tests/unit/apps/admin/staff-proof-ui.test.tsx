// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import {
  cleanup,
  render,
  screen,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Button } from "../../../../packages/ui/components/shadcn/button";
import { useOwnApiDownload } from "../../../../packages/ui/hooks/use-own-api-download";

const EXPORT = "/api/admin/crm/reports/export?slice=donors";
const SUPPORT_EXPORT = "/api/admin/support/reports/export?slice=volume";
const PASSWORD = "/api/admin/staff-session/password";
const send = vi.fn<typeof fetch>();
const handedOver = vi.fn<(filename: string) => void>();
let beforeExport: number;

function exportErrors() {
  return toast
    .getHistory()
    .slice(beforeExport)
    .filter((item) => "type" in item && item.type === "error");
}

function requestsTo(path: string) {
  return send.mock.calls.filter((call) => call[0] === path).length;
}

function ExportButton({
  path = EXPORT,
  name = "Export CSV",
  fileName = "donors.csv",
}: {
  path?: string;
  name?: string;
  fileName?: string;
}) {
  const { download, buttonProps } = useOwnApiDownload();

  return (
    <Button
      {...buttonProps}
      onClick={() => {
        download(path, { fileName }).catch(() => undefined);
      }}
    >
      {name}
    </Button>
  );
}

function answerAnOldSignIn(wrongPasswords = 0) {
  const asked = new Map<string, number>();
  let refusals = wrongPasswords;

  send.mockImplementation(async (path) => {
    if (path === PASSWORD) {
      refusals -= 1;

      return refusals >= 0
        ? Response.json(
            {
              code: "CURRENT_PASSWORD_REFUSED",
              error: "That isn’t your current password.",
            },
            { status: 403 },
          )
        : Response.json({ ok: true });
    }

    if (path !== EXPORT && path !== SUPPORT_EXPORT) {
      throw new Error("Unexpected request");
    }

    const times = (asked.get(path) ?? 0) + 1;
    asked.set(path, times);

    return times === 1
      ? Response.json(
          {
            code: "FRESH_PROOF_REQUIRED",
            error: "Confirm your identity to continue.",
          },
          { status: 403, headers: { "x-asym-fresh-proof": "required" } },
        )
      : new Response("donor,total\n");
  });
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL() {
        return "blob:export";
      }
      static override revokeObjectURL = vi.fn();
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    function captureDownload(this: HTMLAnchorElement) {
      handedOver(this.download);
    },
  );
}

async function confirmIdentity() {
  fireEvent.change(await screen.findByLabelText("Current password"), {
    target: { value: randomUUID() },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm identity" }));
}

async function exportWithAnOldSignIn(wrongPasswords = 0) {
  const { StaffProofPrompt } =
    await import("../../../../apps/admin/app/staff-proof-prompt");

  answerAnOldSignIn(wrongPasswords);
  render(
    <>
      <ExportButton />
      <StaffProofPrompt />
    </>,
  );

  const button = screen.getByRole("button", { name: "Export CSV" });
  button.focus();
  fireEvent.click(button);

  const dialog = await screen.findByRole("dialog", {
    name: "Confirm your identity",
  });

  await waitFor(() =>
    expect(dialog.contains(document.activeElement)).toBe(true),
  );

  return { button, dialog };
}

beforeEach(() => {
  beforeExport = toast.getHistory().length;
  handedOver.mockReset();
  vi.stubGlobal("fetch", send.mockReset());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("focuses the retry instructions without resending a refused work request", async () => {
  const { StaffProofPrompt } =
    await import("../../../../apps/admin/app/staff-proof-prompt");

  send.mockImplementation(async (path) => {
    if (path === "/api/admin/staff-session/factors") {
      return Response.json({ factors: [] });
    }

    if (path !== "/api/admin/staff-session/password") {
      throw new Error("Unexpected staff proof request");
    }

    return Response.json({ ok: true });
  });
  render(<StaffProofPrompt />);
  fireEvent(window, new Event("asym-staff-proof-required"));
  const password = await screen.findByLabelText("Current password");
  fireEvent.change(password, { target: { value: randomUUID() } });
  expect(screen.getByText(/Forgot password/)).toBeTruthy();
  const confirm = screen.getByRole("button", { name: "Confirm identity" });
  confirm.focus();
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(send.mock.calls.map((c) => c[0])).toContain(
      "/api/admin/staff-session/password",
    ),
  );

  const confirmed = await screen.findByRole("dialog", {
    name: "Identity confirmed",
    description: /try your action again/i,
  });

  expect(document.activeElement).toBe(confirmed);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "/api/admin/staff-session/password",
    expect.objectContaining({
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
    }),
  );
});

test.each([
  ["an answer of another shape", {}],
  ["an answer whose ok the screen does not know", { ok: "yes" }],
  ["an answer that says it was not proved", { ok: false }],
])(
  "AL-2674: never says the identity is confirmed after %s, and asks again",
  async (_case, body) => {
    const { StaffProofPrompt } =
      await import("../../../../apps/admin/app/staff-proof-prompt");

    send.mockResolvedValueOnce(Response.json(body));
    render(<StaffProofPrompt />);
    fireEvent(window, new Event("asym-staff-proof-required"));
    const password = await screen.findByLabelText("Current password");
    fireEvent.change(password, { target: { value: randomUUID() } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm identity" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not verify your password. Try again.",
    );
    expect(screen.queryByText("Identity confirmed")).toBeNull();
    expect(screen.queryByText(/try your action again/i)).toBeNull();
    expect(screen.getByLabelText("Current password")).toBeTruthy();
  },
);

test("starts the download that asked for identity once it is confirmed, with no second press", async () => {
  const { button } = await exportWithAnOldSignIn();

  expect(exportErrors()).toEqual([]);
  expect(requestsTo(EXPORT)).toBe(1);

  fireEvent.change(screen.getByLabelText("Current password"), {
    target: { value: randomUUID() },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm identity" }));

  await waitFor(() => expect(handedOver).toHaveBeenCalledOnce());
  expect(handedOver).toHaveBeenCalledWith("donors.csv");
  expect(requestsTo(EXPORT)).toBe(2);
  expect(requestsTo("/api/admin/staff-session/password")).toBe(1);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByText(/try your action again/i)).toBeNull();
  expect(exportErrors()).toEqual([]);
  await waitFor(() => expect(document.activeElement).toBe(button));
  await waitFor(() => expect(button.getAttribute("aria-busy")).toBeNull());
});

test("downloads nothing and says why when the identity dialog is closed without confirming", async () => {
  const { button, dialog } = await exportWithAnOldSignIn();

  expect(exportErrors()).toEqual([]);
  fireEvent.keyDown(dialog, { key: "Escape" });

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(exportErrors()).toHaveLength(1));
  expect(exportErrors()).toContainEqual(
    expect.objectContaining({
      title: "The file didn't download.",
      description: "Confirm your identity to download this file.",
    }),
  );
  expect(requestsTo(EXPORT)).toBe(1);
  expect(send).toHaveBeenCalledOnce();
  expect(handedOver).not.toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement).toBe(button));
  expect(button.getAttribute("aria-busy")).toBeNull();
});

test("sends nothing again after a wrong password, keeps the dialog with its error and the button busy, then downloads once after the right password", async () => {
  const { button } = await exportWithAnOldSignIn(1);

  await confirmIdentity();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "That isn’t your current password.",
  );
  expect(requestsTo(EXPORT)).toBe(1);
  expect(requestsTo(PASSWORD)).toBe(1);
  expect(handedOver).not.toHaveBeenCalled();
  expect(exportErrors()).toEqual([]);
  expect(
    screen.getByRole("dialog", { name: "Confirm your identity" }),
  ).toBeTruthy();
  expect(button.getAttribute("aria-busy")).toBe("true");

  await confirmIdentity();
  await waitFor(() => expect(handedOver).toHaveBeenCalledOnce());
  expect(handedOver).toHaveBeenCalledWith("donors.csv");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(button.getAttribute("aria-busy")).toBeNull());
  expect(requestsTo(EXPORT)).toBe(2);
  expect(requestsTo(PASSWORD)).toBe(2);
  expect(exportErrors()).toEqual([]);
});

test("answers two downloads that wait at once with one confirmation, and asks for each file again exactly once", async () => {
  const { StaffProofPrompt } =
    await import("../../../../apps/admin/app/staff-proof-prompt");

  answerAnOldSignIn();
  render(
    <>
      <ExportButton />
      <ExportButton
        path={SUPPORT_EXPORT}
        name="Export volume"
        fileName="volume.csv"
      />
      <StaffProofPrompt />
    </>,
  );

  const donors = screen.getByRole("button", { name: "Export CSV" });
  const volume = screen.getByRole("button", { name: "Export volume" });
  fireEvent.click(donors);
  fireEvent.click(volume);
  await screen.findByRole("dialog", { name: "Confirm your identity" });
  expect(requestsTo(EXPORT)).toBe(1);
  expect(requestsTo(SUPPORT_EXPORT)).toBe(1);

  await confirmIdentity();
  await waitFor(() => expect(handedOver).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(donors.getAttribute("aria-busy")).toBeNull());
  await waitFor(() => expect(volume.getAttribute("aria-busy")).toBeNull());
  expect(handedOver.mock.calls.map((call) => call[0]).toSorted()).toEqual([
    "donors.csv",
    "volume.csv",
  ]);
  expect(requestsTo(EXPORT)).toBe(2);
  expect(requestsTo(SUPPORT_EXPORT)).toBe(2);
  expect(requestsTo(PASSWORD)).toBe(1);
  expect(exportErrors()).toEqual([]);
});

test("still shows Identity confirmed with Done, and does not close by itself, for the next refused action after a download", async () => {
  await exportWithAnOldSignIn();
  await confirmIdentity();
  await waitFor(() => expect(handedOver).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent(window, new Event("asym-staff-proof-required"));
  await confirmIdentity();

  const confirmed = await screen.findByRole("dialog", {
    name: "Identity confirmed",
    description: /try your action again/i,
  });

  await waitFor(() => expect(document.activeElement).toBe(confirmed));
  expect(requestsTo(PASSWORD)).toBe(2);
  expect(requestsTo(EXPORT)).toBe(2);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(requestsTo(EXPORT)).toBe(2);
  expect(handedOver).toHaveBeenCalledOnce();
  expect(exportErrors()).toEqual([]);
});

test("says at once that identity must be confirmed, and frees the button, when the open dialog has left the page before the download is refused", async () => {
  const { StaffProofPrompt } =
    await import("../../../../apps/admin/app/staff-proof-prompt");

  answerAnOldSignIn();

  const page = render(
    <>
      <ExportButton />
      <StaffProofPrompt />
    </>,
  );

  fireEvent(window, new Event("asym-staff-proof-required"));
  await screen.findByRole("dialog", { name: "Confirm your identity" });
  page.rerender(<ExportButton />);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  const button = await screen.findByRole("button", { name: "Export CSV" });
  fireEvent.click(button);

  await waitFor(() => expect(exportErrors()).toHaveLength(1));
  expect(exportErrors()).toContainEqual(
    expect.objectContaining({
      title: "The file didn't download.",
      description: "Confirm your identity to download this file.",
    }),
  );
  expect(button.getAttribute("aria-busy")).toBeNull();
  expect(requestsTo(EXPORT)).toBe(1);
  expect(send).toHaveBeenCalledOnce();
  expect(handedOver).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});
