import { FileDropZone } from "@asym/ui/components/primitives/file-drop-zone";
import type {
  FileDropZoneWords,
  FileTransfer,
  FileTransferPort,
  FileTransferProgress,
} from "@asym/ui/components/primitives/file-drop-zone";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Stepper } from "@asym/ui/components/primitives/stepper";
import type { StepperStep } from "@asym/ui/components/primitives/stepper";
import { TaskList } from "@asym/ui/components/primitives/task-list";
import type { TaskListGroup } from "@asym/ui/components/primitives/task-list";
import { Button } from "@asym/ui/components/shadcn/button";
import React, { useEffect, useState } from "react";
import { hydrateRoot } from "react-dom/client";

import type { ComponentProps } from "react";

type ControlledTransfer = {
  attempts: number;
  aborted: number;
  receive: (receivedBytes: number) => void;
  drop: (receivedBytes: number) => void;
  finish: (receivedBytes: number) => void;
  fail: (receivedBytes: number) => void;
};

declare global {
  interface Window {
    __transfer?: ControlledTransfer;
    __recoverableErrors?: string[];
  }
}

const STEPS: StepperStep[] = [
  { key: "address", title: "Address", state: "complete", stateText: "Done" },
  {
    key: "parcel",
    title: "Parcel",
    state: "attention",
    stateText: "Needs a look",
  },
  { key: "label", title: "Label", state: "open", stateText: "In progress" },
  {
    key: "collect",
    title: "Collection",
    state: "unavailable",
    stateText: "Not open yet",
    reason: "Finish Label first.",
  },
];

const WORDS: FileDropZoneWords = {
  accepted: "Accepted types: CSV and TSV",
  limits: "One file, up to 1 MB",
  drop: "Drop a file here, or choose one.",
  choose: "Choose file",
  replace: "Choose another file",
  remove: "Remove file",
  chosen: (fileName) => `${fileName} chosen.`,
  removed: (fileName) => `${fileName} removed.`,
  refused: (refusals) =>
    refusals
      .map(({ fileName }) => `${fileName} is not a CSV or TSV file.`)
      .join(" "),
};

const percent = ({ receivedBytes, totalBytes }: FileTransferProgress) =>
  `${Math.floor((receivedBytes / totalBytes) * 100)}%`;

const port: FileTransferPort = {
  transfer: (file, { signal, onProgress, onConnectionLost }) => {
    const { promise, resolve, reject } = Promise.withResolvers<undefined>();
    const before = window.__transfer;

    const controlled: ControlledTransfer = {
      attempts: (before?.attempts ?? 0) + 1,
      aborted: before?.aborted ?? 0,
      receive: (receivedBytes) => {
        onProgress({ receivedBytes, totalBytes: file.size });
      },
      drop: onConnectionLost,
      finish: () => {
        resolve(undefined);
      },
      fail: () => {
        reject(new Error("refused"));
      },
    };

    signal.addEventListener("abort", () => {
      controlled.aborted += 1;
      reject(new Error("aborted"));
    });
    window.__transfer = controlled;

    return promise;
  },
};

const TRANSFER: FileTransfer = {
  port,
  words: {
    progressLabel: "Upload progress",
    resume: () => "Continue upload",
    moving: (progress) => `${percent(progress)} received`,
    disconnected: (progress) =>
      `Connection lost at ${percent(progress)}. The upload goes on when it returns.`,
    reconnected: (progress) => `Connected again at ${percent(progress)}.`,
    finished: () => "Upload complete.",
    failed: () => "The upload stopped. Your file is still here.",
  },
};

function PlainLink({ children, ...props }: ComponentProps<"a">) {
  return <a {...props}>{children}</a>;
}

const ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="12" r="9" />
  </svg>
);

const GROUPS: TaskListGroup[] = [
  {
    key: "prepare",
    title: "Prepare",
    tasks: [
      {
        key: "room",
        title: "Book the room",
        summary: "Reserve a room for the day.",
        status: { tone: "success", icon: ICON, text: "Done" },
        updated: "Last updated by Amara Okafor, 3 March 2027",
        link: { text: "Open booking", render: <PlainLink href="#room" /> },
      },
      {
        key: "food",
        title: "Order food",
        summary: "Choose a menu.",
        status: { tone: "warning", icon: ICON, text: "Needs attention" },
        updated: "Last updated by Lucas Silva, 4 March 2027",
        link: { text: "Open menu", render: <PlainLink href="#food" /> },
      },
      {
        key: "music",
        title: "Find musicians",
        summary: "Ask two groups.",
        status: { tone: "info", icon: ICON, text: "In progress" },
        updated: "Last updated by Lucas Silva, 5 March 2027",
        link: { text: "Open musicians", render: <PlainLink href="#music" /> },
      },
    ],
  },
  {
    key: "day",
    title: "On the day",
    tasks: [
      {
        key: "doors",
        title: "Open the doors",
        summary: "Let people in.",
        status: { tone: "neutral", icon: ICON, text: "Cannot start yet" },
        updated: "Last updated by Amara Okafor, 5 March 2027",
        blockedReason: "Order food must be done first.",
        link: { text: "Open doors plan", render: <PlainLink href="#doors" /> },
      },
    ],
  },
];

function Announcer() {
  const announce = useStatusAnnouncer();

  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          announce("12 results");
        }}
      >
        Show 12 results
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          announce("3 results");
        }}
      >
        Show 3 results
      </Button>
    </div>
  );
}

export function App() {
  const [current, setCurrent] = useState("label");

  useEffect(() => {
    document.documentElement.dataset.hydrated = "true";
  }, []);

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-8 bg-background p-4 text-foreground">
      <h1 className="text-xl font-semibold">Shared parts</h1>
      <Stepper
        aria-label="Send a parcel"
        steps={STEPS}
        value={current}
        onStepSelect={setCurrent}
      />
      <form>
        <FileDropZone
          aria-label="Your list"
          accept={[".csv", ".tsv"]}
          maxSize={1_000_000}
          name="list"
          words={WORDS}
          transfer={TRANSFER}
        />
      </form>
      <Announcer />
      <TaskList groups={GROUPS} />
    </main>
  );
}

if (typeof document !== "undefined") {
  const root = document.querySelector("#root");

  if (root) {
    hydrateRoot(root, <App />, {
      onRecoverableError: (error) => {
        (window.__recoverableErrors ??= []).push(String(error));
      },
    });
  }
}
