// @vitest-environment jsdom

import "./ui-sdk-strict";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Activity } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { getAgentBridge } from "../../../../../../packages/ui/components/primitives/agent-bridge";
import { FileDropZone } from "../../../../../../packages/ui/components/primitives/file-drop-zone";
import type {
  FileDropZoneProps,
  FileDropZoneWords,
  FileTransferPort,
  FileTransferProgress,
  FileTransferWords,
} from "../../../../../../packages/ui/components/primitives/file-drop-zone";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const WORDS: FileDropZoneWords = {
  accepted: "Accepted: CSV and TSV",
  limits: "Up to 10 bytes",
  drop: "Put a file here",
  choose: "Pick a file",
  replace: "Pick another file",
  remove: "Take it away",
  chosen: (fileName) => `${fileName} picked`,
  removed: (fileName) => `${fileName} taken away`,
  refused: (refusals) =>
    refusals
      .map(({ fileName, reasons }) => `${fileName}: ${reasons.join("+")}`)
      .join("; "),
};

const share = ({ receivedBytes, totalBytes }: FileTransferProgress) =>
  `${receivedBytes} of ${totalBytes}`;

const TRANSFER_WORDS: FileTransferWords = {
  progressLabel: "Sending",
  resume: () => "Go on",
  moving: (progress) => `Sending ${share(progress)}`,
  disconnected: (progress) => `Line dropped at ${share(progress)}`,
  reconnected: (progress) => `Line back at ${share(progress)}`,
  finished: () => "All sent",
  failed: (cause) =>
    `Stopped: ${cause instanceof Error ? cause.message : "unknown"}`,
};

const unread = () => {
  throw new Error("The file's content was read.");
};

function closedFile(name: string, type = "text/csv", size = 10) {
  const file = new File(["x".repeat(size)], name, { type });

  return Object.assign(file, {
    text: unread,
    stream: unread,
    arrayBuffer: unread,
    bytes: unread,
    slice: unread,
  });
}

type Attempt = Parameters<FileTransferPort["transfer"]>[1] & {
  file: File;
  finish: () => void;
  fail: (cause: Error) => void;
};

function controlledPort() {
  const attempts: Attempt[] = [];

  const port: FileTransferPort = {
    transfer: (file, options) => {
      const { promise, resolve, reject } = Promise.withResolvers<undefined>();
      options.signal.addEventListener("abort", () => {
        reject(new Error("aborted"));
      });
      attempts.push({
        ...options,
        file,
        finish: () => {
          resolve(undefined);
        },
        fail: reject,
      });

      return promise;
    },
  };

  const attempt = (index: number) => {
    const found = attempts[index];
    assert.isDefined(found);

    return found;
  };

  return { port, attempts, attempt };
}

let spoken: string[] = [];
let observer: MutationObserver | undefined;

const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  spoken = [];
  observer = new MutationObserver(() => {
    const text = document.querySelector('[aria-live="polite"]')?.textContent;

    if (text) {
      spoken.push(text);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  observer?.disconnect();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const listenToRegion = () => {
  const region = document.querySelector('[aria-live="polite"]');
  assert.instanceOf(region, HTMLElement);
  const heard: string[] = [];

  observer?.disconnect();
  observer = new MutationObserver(() => {
    if (region.textContent) {
      heard.push(region.textContent);
    }
  });
  observer.observe(region, {
    characterData: true,
    childList: true,
    subtree: true,
  });

  return heard;
};

const zone = () => {
  const element = document.querySelector('[data-slot="file-input-dropzone"]');
  assert.instanceOf(element, HTMLElement);

  return element;
};

const refusal = () => {
  const element = document.querySelector('[data-slot="field-error"]');
  assert.instanceOf(element, HTMLElement);
  expect(element.getAttribute("role")).toBe("alert");

  return element;
};

const input = () => {
  const element = document.querySelector('input[type="file"]');
  assert.instanceOf(element, HTMLInputElement);

  return element;
};

class FileDragEvent extends MouseEvent {
  dataTransfer: { types: string[]; files: File[]; items: never[] };

  constructor(type: string, files: File[]) {
    super(type, { bubbles: true, cancelable: true });
    this.dataTransfer = { types: ["Files"], files, items: [] };
  }
}

Object.assign(window, { DragEvent: FileDragEvent });

const drop = async (...files: File[]) => {
  await act(async () => {
    fireEvent(zone(), new FileDragEvent("drop", files));
  });
};

const pick = async (...files: File[]) => {
  await act(async () => {
    fireEvent.change(input(), { target: { files } });
  });
};

const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

const zoneProps = {
  "aria-label": "Your list",
  accept: [".csv", ".tsv"],
  maxSize: 10,
  words: WORDS,
} satisfies FileDropZoneProps;

function mount(
  props: Partial<
    Pick<FileDropZoneProps, "shownFileName" | "transfer" | "validate" | "words">
  > = {},
) {
  const onFileChange = vi.fn<(file: File | null) => void>();
  const all = { ...zoneProps, onFileChange, ...props };

  return { onFileChange, all, ...render(<FileDropZone {...all} />) };
}

const sending = (port: FileTransferPort) => ({
  transfer: { port, words: TRANSFER_WORDS },
});

const progress = () => screen.getByRole("progressbar", { name: "Sending" });

describe("FileDropZone choosing a file", () => {
  it("shows a named button with the accepted types and limits in text", async () => {
    mount();

    const button = screen.getByRole("button", { name: "Pick a file" });
    expect(screen.getByRole("group", { name: "Your list" })).not.toBeNull();

    const described = (button.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.querySelector(`[id="${id}"]`)?.textContent);

    expect(described).toEqual(["Accepted: CSV and TSV", "Up to 10 bytes"]);

    const open = vi.spyOn(input(), "click").mockImplementation(() => {});
    await press("Pick a file");
    expect(open).toHaveBeenCalledOnce();
  });

  it.each([
    ["the picker", pick],
    ["a drop", drop],
  ])("takes a file from %s without reading it", async (_way, give) => {
    const { onFileChange } = mount();
    const objectUrl = vi.fn<() => string>(() => "blob:x");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: objectUrl }));
    const file = closedFile("people.csv");
    await give(file);
    await pass(1000);

    expect(onFileChange).toHaveBeenCalledExactlyOnceWith(file);
    expect(screen.getByText("people.csv")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Pick another file" }),
    ).not.toBeNull();
    expect(spoken).toEqual(["people.csv picked"]);
    expect(objectUrl).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("refuses a wrong type, a file that is too large and a second file in the caller's words, and keeps the present one", async () => {
    const { onFileChange } = mount();
    await pick(closedFile("people.csv"));
    onFileChange.mockClear();

    await drop(closedFile("photo.png", "image/png"));
    expect(refusal().textContent).toBe("photo.png: file-type");
    await pick(closedFile("huge.csv", "text/csv", 11));
    expect(refusal().textContent).toBe("huge.csv: file-too-large");
    expect(screen.getByText("people.csv")).not.toBeNull();
    expect(onFileChange).not.toHaveBeenCalled();

    await drop(closedFile("one.csv"), closedFile("two.csv"));
    expect(refusal().textContent).toBe("two.csv: too-many-files");
    expect(screen.getByText("one.csv")).not.toBeNull();
    await pass(5000);
    expect(spoken).toEqual(["people.csv picked", "one.csv picked"]);
  });

  it("speaks a refusal again when the same file is refused again, and clears it once a file is taken", async () => {
    mount();
    await pick(closedFile("photo.png", "image/png"));
    const first = refusal();
    await pick(closedFile("photo.png", "image/png"));
    expect(refusal()).not.toBe(first);
    expect(
      screen
        .getByRole("button", { name: "Pick a file" })
        .getAttribute("aria-describedby")
        ?.split(" "),
    ).toContain(refusal().id);

    await pick(closedFile("people.csv"));
    expect(document.querySelector('[data-slot="field-error"]')).toBeNull();
  });

  it("removes the file with an ordinary button and puts focus back on the choose button", async () => {
    const { onFileChange } = mount();
    await pick(closedFile("people.csv"));
    screen.getByRole("button", { name: "Take it away" }).focus();
    await press("Take it away");
    await pass(5000);

    expect(onFileChange).toHaveBeenLastCalledWith(null);
    expect(screen.queryByText("people.csv")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Pick a file" }),
    );
    expect(spoken).toEqual(["people.csv picked", "people.csv taken away"]);
  });

  it("shows the caller's words in place of the file's name, also on the remove button", async () => {
    mount({ shownFileName: "Name not shown" });
    await pick(closedFile("people.csv"));

    const described = screen
      .getByRole("button", { name: "Take it away" })
      .getAttribute("aria-describedby");

    expect(document.querySelector(`[id="${described}"]`)?.textContent).toBe(
      "Name not shown",
    );
    expect(screen.queryByText("people.csv")).toBeNull();
  });

  it("shows no word the caller did not give", async () => {
    const { container } = mount();
    await pick(closedFile("people.csv"));

    expect(container.textContent).toBe(
      [
        WORDS.drop,
        WORDS.accepted,
        WORDS.limits,
        WORDS.replace,
        "people.csv",
        WORDS.remove,
      ].join(""),
    );
    expect(
      [...container.querySelectorAll("[aria-label]")].map((element) =>
        element.getAttribute("aria-label"),
      ),
    ).toEqual(["Your list"]);
  });

  it("keeps the file and its name from the page's agent", async () => {
    mount();
    await pick(closedFile("people.csv"));
    await pass(5000);
    vi.useRealTimers();
    const bridge = await getAgentBridge();
    const seen = JSON.stringify(bridge.snapshot());

    expect(seen).not.toContain("people.csv");
    expect(seen).not.toContain("file-input");
    vi.useFakeTimers();
  });

  it("hydrates its server markup", async () => {
    const errors: unknown[] = [];
    const host = document.createElement("div");
    host.innerHTML = renderToString(<FileDropZone {...zoneProps} />);
    document.body.append(host);

    const root = await act(async () =>
      hydrateRoot(host, <FileDropZone {...zoneProps} />, {
        onRecoverableError: (error) => {
          errors.push(error);
        },
      }),
    );

    expect(errors).toEqual([]);
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});

describe("FileDropZone sending a file through its port", () => {
  it("goes on from where it stopped after a dropped connection, and finishes", async () => {
    const { port, attempts, attempt } = controlledPort();
    mount(sending(port));
    const file = closedFile("people.csv");
    await pick(file);

    expect(attempts).toHaveLength(1);
    expect(attempt(0).file).toBe(file);
    expect(progress().getAttribute("aria-valuenow")).toBe("0");

    await act(async () => {
      attempt(0).onProgress({ receivedBytes: 4, totalBytes: 10 });
    });
    expect(progress().getAttribute("aria-valuenow")).toBe("40");
    expect(screen.getByText("Sending 4 of 10")).not.toBeNull();

    await act(async () => {
      attempt(0).onConnectionLost();
    });
    expect(progress().getAttribute("aria-valuenow")).toBe("40");
    expect(screen.getByText("Line dropped at 4 of 10")).not.toBeNull();

    await act(async () => {
      attempt(0).onProgress({ receivedBytes: 5, totalBytes: 10 });
    });
    expect(progress().getAttribute("aria-valuenow")).toBe("50");
    expect(screen.getByText("Sending 5 of 10")).not.toBeNull();

    await act(async () => {
      attempt(0).finish();
    });
    expect(progress().getAttribute("aria-valuenow")).toBe("100");
    expect(screen.getByText("All sent")).not.toBeNull();
    await pass(10_000);

    expect(attempts).toHaveLength(1);
    expect(spoken).toEqual([
      "people.csv picked",
      "Line dropped at 4 of 10",
      "Line back at 5 of 10",
      "All sent",
    ]);
  });

  it("speaks a dropped connection once, however often the port reports it", async () => {
    const { port, attempt } = controlledPort();
    mount(sending(port));
    await pick(closedFile("people.csv"));
    await act(async () => {
      attempt(0).onConnectionLost();
      attempt(0).onConnectionLost();
    });
    await pass(60_000);
    await act(async () => {
      attempt(0).onConnectionLost();
    });
    await pass(5000);

    expect(spoken).toEqual(["people.csv picked", "Line dropped at 0 of 10"]);
  });

  it("says and shows another reason for the break as soon as it is another one", async () => {
    const { port, attempt } = controlledPort();
    let reason = "Server busy";
    mount({
      transfer: {
        port,
        words: { ...TRANSFER_WORDS, disconnected: () => reason },
      },
    });
    await pick(closedFile("people.csv"));
    await act(async () => {
      attempt(0).onConnectionLost();
    });
    await pass(5000);
    reason = "No network";
    await act(async () => {
      attempt(0).onConnectionLost();
      attempt(0).onConnectionLost();
    });
    await pass(5000);

    expect(screen.getAllByText("No network")).not.toEqual([]);
    expect(screen.queryByText("Server busy")).toBeNull();
    expect(spoken).toEqual(["people.csv picked", "Server busy", "No network"]);
  });

  it("refuses a file for the reason its page gives, and takes another one", async () => {
    const refused = vi.fn<FileDropZoneProps["words"]["refused"]>(
      () => "Refused",
    );

    const { onFileChange } = mount({
      words: { ...WORDS, refused },
      validate: ({ name }) => (name === "old.csv" ? "too-old" : null),
    });

    await drop(closedFile("old.csv"));
    expect(refused).toHaveBeenLastCalledWith(
      [expect.objectContaining({ fileName: "old.csv", reasons: ["too-old"] })],
      false,
    );
    expect(onFileChange).not.toHaveBeenCalled();
    await drop(closedFile("people.csv"));
    expect(onFileChange).toHaveBeenCalledOnce();
  });

  it("tells the words of a refusal whether another file was taken with it", async () => {
    const refused = vi.fn(() => "Refused");
    mount({ words: { ...WORDS, refused } });
    const photo = closedFile("photo.png", "image/png");
    await drop(photo, closedFile("people.csv"));
    expect(refused).toHaveBeenLastCalledWith(expect.any(Array), true);
    await drop(photo);
    expect(refused).toHaveBeenLastCalledWith(expect.any(Array), false);
  });

  it("keeps the file and its progress after a failure, and goes on with the same file when asked", async () => {
    const { port, attempts, attempt } = controlledPort();
    mount(sending(port));
    const file = closedFile("people.csv");
    await pick(file);
    await act(async () => {
      attempt(0).onProgress({ receivedBytes: 4, totalBytes: 10 });
      attempt(0).fail(new Error("no room"));
    });

    expect(screen.getByText("Stopped: no room")).not.toBeNull();
    expect(screen.getByText("people.csv")).not.toBeNull();
    expect(progress().getAttribute("aria-valuenow")).toBe("40");
    expect(attempts).toHaveLength(1);

    screen.getByRole("button", { name: "Go on" }).focus();
    await press("Go on");
    expect(attempts).toHaveLength(2);
    expect(attempt(1).file).toBe(file);
    expect(progress().getAttribute("aria-valuenow")).toBe("40");
    expect(screen.queryByRole("button", { name: "Go on" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("offers for each failure what helps with it, and nothing when nothing does", async () => {
    const { port, attempts, attempt } = controlledPort();
    const helps = new Map([["no room", "Begin again"]]);

    mount({
      transfer: {
        port,
        words: {
          ...TRANSFER_WORDS,
          resume: (cause) =>
            cause instanceof Error ? (helps.get(cause.message) ?? null) : null,
        },
      },
    });
    await pick(closedFile("people.csv"));
    await act(async () => {
      attempt(0).fail(new Error("no room"));
    });
    await press("Begin again");
    expect(attempts).toHaveLength(2);
    await act(async () => {
      attempt(1).fail(new Error("file is gone"));
    });

    expect(screen.getByText("Stopped: file is gone")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Begin again" })).toBeNull();
  });

  it("speaks a second failure in the same words after sending went on", async () => {
    const { port, attempt } = controlledPort();
    mount({
      transfer: {
        port,
        words: { ...TRANSFER_WORDS, failed: () => "Sending stopped" },
      },
    });
    const heard = listenToRegion();
    await pick(closedFile("people.csv"));
    await pass(5000);
    await act(async () => {
      attempt(0).fail(new Error("no room"));
    });
    await pass(5000);
    await press("Go on");
    await act(async () => {
      attempt(1).fail(new Error("no room"));
    });
    await pass(5000);

    expect(heard).toEqual([
      "people.csv picked",
      "Sending stopped",
      "Sending stopped",
    ]);
  });

  it.each([
    ["with a transfer", true],
    ["without a transfer", false],
  ])(
    "speaks a replacement file that has the same name, %s",
    async (_way, sends) => {
      mount(sends ? sending(controlledPort().port) : {});
      const heard = listenToRegion();
      await pick(closedFile("people.csv"));
      await pass(5000);
      await pick(closedFile("people.csv", "text/csv", 8));
      await pass(5000);

      expect(heard).toEqual(["people.csv picked", "people.csv picked"]);
    },
  );

  it("shows an empty file as full once it is sent", async () => {
    const { port, attempt } = controlledPort();
    mount(sending(port));
    await pick(closedFile("empty.csv", "text/csv", 0));
    expect(progress().getAttribute("aria-valuenow")).toBe("0");
    await act(async () => {
      attempt(0).finish();
    });

    expect(progress().getAttribute("aria-valuenow")).toBe("100");
  });

  it("stays determinate when the port reports a count that is not a number", async () => {
    const { port, attempt } = controlledPort();
    mount(sending(port));
    await pick(closedFile("people.csv"));
    await act(async () => {
      attempt(0).onProgress({ receivedBytes: Number.NaN, totalBytes: 10 });
    });

    expect(progress().getAttribute("aria-valuenow")).toBe("0");
  });

  it("treats a port that throws at once as a failure", async () => {
    mount(
      sending({
        transfer: () => {
          throw new Error("not ready");
        },
      }),
    );
    await pick(closedFile("people.csv"));

    expect(screen.getByText("Stopped: not ready")).not.toBeNull();
  });

  it("stops the old transfer when the file is replaced, and ignores what it still reports", async () => {
    const { port, attempts, attempt } = controlledPort();
    mount(sending(port));
    await pick(closedFile("old.csv"));
    await act(async () => {
      attempt(0).onProgress({ receivedBytes: 9, totalBytes: 10 });
    });
    await pick(closedFile("new.csv"));

    expect(attempts).toHaveLength(2);
    expect(attempt(0).signal.aborted).toBe(true);
    expect(attempt(1).signal.aborted).toBe(false);
    await act(async () => {
      attempt(0).onProgress({ receivedBytes: 10, totalBytes: 10 });
    });
    expect(progress().getAttribute("aria-valuenow")).toBe("0");
    expect(screen.queryByText("Stopped: aborted")).toBeNull();
  });

  it("stops the transfer when the file is removed or the page goes away, not when a file is refused", async () => {
    const { port, attempt } = controlledPort();
    const view = mount(sending(port));
    await pick(closedFile("people.csv"));
    await pick(closedFile("photo.png", "image/png"));
    expect(attempt(0).signal.aborted).toBe(false);
    await press("Take it away");
    expect(attempt(0).signal.aborted).toBe(true);
    expect(screen.queryByRole("progressbar")).toBeNull();

    await pick(closedFile("people.csv"));
    view.unmount();
    expect(attempt(1).signal.aborted).toBe(true);
  });

  it("goes on from its progress when a hidden page is shown again", async () => {
    const { port, attempts, attempt } = controlledPort();
    const props = { ...zoneProps, ...sending(port) };

    const page = (mode: "hidden" | "visible") => (
      <Activity mode={mode}>
        <FileDropZone {...props} />
      </Activity>
    );

    const view = render(page("visible"));
    await pick(closedFile("people.csv"));
    await act(async () => {
      attempt(0).onProgress({ receivedBytes: 4, totalBytes: 10 });
    });
    view.rerender(page("hidden"));
    await pass(0);
    expect(attempt(0).signal.aborted).toBe(true);
    view.rerender(page("visible"));
    await pass(5000);
    expect(spoken).toEqual(["people.csv picked"]);

    expect(attempts).toHaveLength(2);
    expect(attempt(1).file).toBe(attempt(0).file);
    expect(progress().getAttribute("aria-valuenow")).toBe("40");
  });

  it("throws nothing away when a day passes", async () => {
    const { port, attempts, attempt } = controlledPort();
    mount(sending(port));
    await pick(closedFile("people.csv"));
    await act(async () => {
      attempt(0).onProgress({ receivedBytes: 4, totalBytes: 10 });
      attempt(0).onConnectionLost();
    });
    await pass(86_400_000);

    expect(screen.getByText("people.csv")).not.toBeNull();
    expect(progress().getAttribute("aria-valuenow")).toBe("40");
    expect(attempt(0).signal.aborted).toBe(false);
    expect(attempts).toHaveLength(1);
  });
});
