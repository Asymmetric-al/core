// @vitest-environment jsdom
import { toast } from "sonner";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForStaffProofWith } from "../../../../packages/database/own-api";
import { Button } from "../../../../packages/ui/components/shadcn/button";
import { useOwnApiDownload } from "../../../../packages/ui/hooks/use-own-api-download";

/**
 * `useOwnApiDownload` (WP2b, AL-2675; council round 1 on slice B, SB3 and the
 * minor item on the failure toast). A download button keeps keyboard focus
 * while the file loads and says it is busy, and a refusal is told in plain
 * words, never as the route's text or an HTTP status.
 */
const send = vi.fn<typeof fetch>();
const onRefusal = vi.fn<(status: number) => void>();
const onSuccess = vi.fn<() => void>();
const toastId: unknown = expect.any(Number);
const ASSIGNMENT_REFUSAL = "Your active assignment can’t open this file.";
let beforeDownload: number;
let forgetIdentityDialog: (() => void) | undefined;

function identityRequest() {
  return Response.json(
    {
      code: "FRESH_PROOF_REQUIRED",
      error: "Confirm your identity to continue.",
    },
    { status: 403, headers: { "x-asym-fresh-proof": "required" } },
  );
}

function identityDialog(answer: () => Promise<boolean> | null) {
  const asked = vi.fn(answer);
  forgetIdentityDialog = waitForStaffProofWith(asked);

  return asked;
}

function captureFileHandOff() {
  const clicked = vi.fn<(href: string, filename: string) => void>();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL() {
        return "blob:download";
      }
      static override revokeObjectURL = vi.fn();
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    function captureDownload(this: HTMLAnchorElement) {
      clicked(this.href, this.download);
    },
  );

  return clicked;
}

function downloadErrors() {
  return toast
    .getHistory()
    .slice(beforeDownload)
    .filter((item) => "type" in item && item.type === "error");
}

function StatementButton({
  downloads,
  failures,
}: {
  downloads: Promise<void>[];
  failures?: Readonly<Record<number, string>>;
}) {
  const { download, buttonProps } = useOwnApiDownload();

  return (
    <Button
      {...buttonProps}
      onClick={() => {
        downloads.push(
          download("/api/donor/statements/2026", {
            failures,
            onRefusal,
            onSuccess,
          }),
        );
      }}
    >
      2026 giving statement
    </Button>
  );
}

beforeEach(() => {
  beforeDownload = toast.getHistory().length;
  vi.stubGlobal("fetch", send.mockReset());
});

afterEach(() => {
  cleanup();
  forgetIdentityDialog?.();
  forgetIdentityDialog = undefined;

  if (vi.isFakeTimers()) {
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
  }

  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const STATEMENT_REQUEST = [
  "/api/donor/statements/2026",
  {
    credentials: "same-origin",
    cache: "no-store",
    headers: new Headers(),
    signal: undefined,
  },
] as const;

function expectStatementRequest() {
  expect(send).toHaveBeenCalledExactlyOnceWith(...STATEMENT_REQUEST);
}

describe("useOwnApiDownload", () => {
  it("keeps keyboard focus on the button while the file loads, and says it is busy", async () => {
    let finish!: (value: Response) => void;
    send.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const clicked = captureFileHandOff();
    const downloads: Promise<void>[] = [];
    render(<StatementButton downloads={downloads} />);

    const button = screen.getByRole("button", {
      name: "2026 giving statement",
    });

    button.focus();

    fireEvent.click(button);

    // A native `disabled` would drop focus to the page; the button stays
    // focusable, refuses a second press, and reports the work in progress.
    expect(send).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(send).toHaveBeenCalledOnce();

    expectStatementRequest();
    await act(async () => {
      finish(new Response("file"));
      await Promise.all(downloads);
    });
    expect(clicked).toHaveBeenCalledExactlyOnceWith(
      "blob:download",
      "download",
    );
    expect(downloadErrors()).toHaveLength(0);

    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-busy")).toBeNull();
    // Base UI keeps the attribute on a focusable-when-disabled button, as false.
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
  });

  it.each([
    [401, "Your session has ended. Sign in again, then try once more."],
    [403, "This file isn't available to your account."],
    [404, "This file couldn't be found."],
    [500, "Something went wrong on our side. Try again in a moment."],
  ])(
    "tells a refused download (%i) in plain words, not the route's text",
    async (status, plain) => {
      send.mockResolvedValueOnce(
        Response.json({ error: "Unauthorized" }, { status }),
      );
      const downloads: Promise<void>[] = [];
      render(<StatementButton downloads={downloads} />);

      fireEvent.click(
        screen.getByRole("button", { name: "2026 giving statement" }),
      );

      await Promise.all(downloads);
      await waitFor(() => expect(downloadErrors()).toHaveLength(1));
      expectStatementRequest();
      expect(onRefusal).toHaveBeenCalledExactlyOnceWith(status);
      expect(onSuccess).not.toHaveBeenCalled();
      expect(downloadErrors()).toContainEqual({
        type: "error",
        id: toastId,
        dismissible: true,
        title: "The file didn't download.",
        description: plain,
      });
      expect(JSON.stringify(downloadErrors())).not.toMatch(
        /Unauthorized|status/i,
      );
    },
  );

  it("tells a lost connection in plain words", async () => {
    send.mockRejectedValue(new TypeError("Failed to fetch"));
    const downloads: Promise<void>[] = [];
    render(<StatementButton downloads={downloads} />);

    fireEvent.click(
      screen.getByRole("button", { name: "2026 giving statement" }),
    );

    await Promise.all(downloads);
    await waitFor(() => expect(downloadErrors()).toHaveLength(1));
    expectStatementRequest();
    expect(downloadErrors()).toContainEqual({
      type: "error",
      id: toastId,
      dismissible: true,
      title: "The file didn't download.",
      description: "Check your connection and try again.",
    });
  });

  it("shows only the identity dialog while it is open, then downloads once the person has confirmed", async () => {
    send
      .mockResolvedValueOnce(identityRequest())
      .mockResolvedValueOnce(new Response("file"));
    let confirm!: (confirmed: boolean) => void;

    const asked = identityDialog(
      () =>
        new Promise<boolean>((resolve) => {
          confirm = resolve;
        }),
    );

    const downloads: Promise<void>[] = [];
    render(<StatementButton downloads={downloads} />);

    const button = screen.getByRole("button", {
      name: "2026 giving statement",
    });

    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());

    expectStatementRequest();
    expect(downloadErrors()).toHaveLength(0);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(button);

    const clicked = captureFileHandOff();

    await act(async () => {
      confirm(true);
      await Promise.all(downloads);
    });

    expect(send.mock.calls).toEqual([STATEMENT_REQUEST, STATEMENT_REQUEST]);
    expect(onSuccess).toHaveBeenCalledOnce();
    expect(onRefusal).not.toHaveBeenCalled();
    expect(clicked).toHaveBeenCalledExactlyOnceWith(
      "blob:download",
      "download",
    );
    expect(downloadErrors()).toHaveLength(0);
    expect(button.getAttribute("aria-busy")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it.each([
    [
      "the person closes the identity dialog",
      () => identityDialog(() => Promise.resolve(false)),
    ],
    ["no identity dialog is open", () => identityDialog(() => null)],
    ["the page has no identity dialog", () => undefined],
  ])(
    "says that identity must be confirmed, not that the file is unavailable, when %s",
    async (_case, arrange) => {
      send.mockResolvedValueOnce(identityRequest());
      arrange();
      const clicked = captureFileHandOff();
      const downloads: Promise<void>[] = [];
      render(
        <StatementButton
          downloads={downloads}
          failures={{ 403: ASSIGNMENT_REFUSAL }}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "2026 giving statement" }),
      );

      await act(async () => {
        await Promise.all(downloads);
      });
      expectStatementRequest();
      expect(clicked).not.toHaveBeenCalled();
      expect(onRefusal).not.toHaveBeenCalled();
      expect(onSuccess).not.toHaveBeenCalled();
      expect(downloadErrors()).toEqual([
        {
          type: "error",
          id: toastId,
          dismissible: true,
          title: "The file didn't download.",
          description: "Confirm your identity to download this file.",
        },
      ]);
    },
  );

  it("keeps the page's own words for a refusal that is not about identity", async () => {
    send.mockResolvedValueOnce(
      Response.json({ error: "Forbidden" }, { status: 403 }),
    );
    const asked = identityDialog(() => Promise.resolve(true));
    const downloads: Promise<void>[] = [];
    render(
      <StatementButton
        downloads={downloads}
        failures={{ 403: ASSIGNMENT_REFUSAL }}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "2026 giving statement" }),
    );

    await act(async () => {
      await Promise.all(downloads);
    });
    expectStatementRequest();
    expect(asked).not.toHaveBeenCalled();
    expect(downloadErrors()).toEqual([
      {
        type: "error",
        id: toastId,
        dismissible: true,
        title: "The file didn't download.",
        description: ASSIGNMENT_REFUSAL,
      },
    ]);
  });
});
