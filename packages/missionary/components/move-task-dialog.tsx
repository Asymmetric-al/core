"use client";

import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Select,
  SelectContent,
  SelectControlLabel,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { TriangleAlert } from "lucide-react";
import * as React from "react";

import { useOverlaysPaused } from "./paused-overlays";
import { useParkedSubmit } from "../hooks/use-parked-submit";

import type { Task, TaskStatus } from "../types";

const TOP = "top";

export type MoveColumn = {
  id: TaskStatus;
  label: string;
  tasks: Task[];
  hasMore: boolean;
};

export type MoveChoice = { status: TaskStatus; index: number };

export type MoveOutcome =
  | { kind: "moved"; message: string }
  | { kind: "not_moved"; message: string }
  | { kind: "closed" };

function placesIn(column: MoveColumn | undefined, taskId: string) {
  const others = (column?.tasks ?? []).filter(({ id }) => id !== taskId);

  return [
    { value: TOP, label: "Position 1, at the top" },
    ...others.map(({ id, title }, index) => ({
      value: id,
      label: `Position ${index + 2}, after ${title}`,
    })),
  ];
}

function placeOf(column: MoveColumn | undefined, taskId: string) {
  const index = column?.tasks.findIndex(({ id }) => id === taskId) ?? -1;

  return column?.tasks[index - 1]?.id ?? TOP;
}

function MoveTaskForm({
  task,
  columns,
  onMove,
  onPendingChange,
  onCancel,
}: {
  task: Task;
  columns: MoveColumn[];
  onMove: (choice: MoveChoice) => Promise<MoveOutcome>;
  onPendingChange: (pending: boolean) => void;
  onCancel: () => void;
}) {
  const home = columns.find(({ id }) => id === task.status);
  const homePlace = placeOf(home, task.id);

  const [chosen, setChosen] = React.useState({
    status: task.status,
    place: homePlace,
  });

  const announceStatus = useStatusAnnouncer();
  const [pending, setPending] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const column = columns.find(({ id }) => id === chosen.status);
  const places = placesIn(column, task.id);

  const index = Math.max(
    places.findIndex(({ value }) => value === chosen.place),
    0,
  );

  const place = places[index]?.value ?? TOP;

  const isHere =
    !pending && chosen.status === task.status && place === homePlace;

  const formRef = React.useRef<HTMLFormElement>(null);
  const disabled = pending || isHere;
  const moveRef = useParkedSubmit({ formRef, disabled, pending });

  async function submit() {
    if (pending || isHere) {
      return;
    }

    setPending(true);
    onPendingChange(true);
    setProblem(null);

    try {
      const outcome = await onMove({ status: chosen.status, index });

      if (outcome.kind === "not_moved") {
        setProblem(outcome.message);
      } else if (outcome.kind === "moved") {
        announceStatus(outcome.message);
      }
    } finally {
      setPending(false);
      onPendingChange(false);
    }
  }

  return (
    <form
      ref={formRef}
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-4 outline-none"
      aria-busy={pending}
      onSubmit={(event) => {
        event.preventDefault();
        submit().catch(() => undefined);
      }}
    >
      {problem ? (
        <Alert variant="destructive" role="alert">
          <TriangleAlert aria-hidden />
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex min-w-0 flex-col gap-2">
        <Select
          items={columns.map(({ id, label }) => ({ value: id, label }))}
          value={chosen.status}
          disabled={pending}
          onValueChange={(status) => {
            if (status) {
              setChosen({
                status,
                place: status === task.status ? homePlace : TOP,
              });
            }
          }}
        >
          <SelectControlLabel>Column</SelectControlLabel>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {columns.map(({ id, label }) => (
                <SelectItem key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <Select
          wrapLabels
          items={places}
          value={place}
          disabled={pending}
          onValueChange={(next) => {
            if (next) {
              setChosen({ status: chosen.status, place: next });
            }
          }}
        >
          <SelectControlLabel>Place</SelectControlLabel>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {places.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {column?.hasMore ? (
          <p className="text-sm text-muted-foreground">
            Only the tasks now shown in {column.label} are listed.
          </p>
        ) : null}
        {isHere ? (
          <p className="text-sm text-muted-foreground">
            The task is at this place now.
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button ref={moveRef} type="submit" disabled={disabled}>
          {pending ? "Moving…" : "Move task"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function MoveTaskDialog({
  open,
  onOpenChange,
  task,
  columns,
  onMove,
  finalFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: Task | null;
  columns: MoveColumn[];
  onMove: (task: Task, choice: MoveChoice) => Promise<MoveOutcome>;
  finalFocus: React.ComponentProps<typeof DialogContent>["finalFocus"];
}) {
  const paused = useOverlaysPaused();
  const pending = React.useRef(false);

  return (
    <Dialog
      open={open && !paused && task !== null}
      onOpenChange={(next, details) => {
        if (!next && pending.current) {
          details.cancel();

          return;
        }

        onOpenChange(next);
      }}
    >
      <DialogContent scrollable finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>Move task</DialogTitle>
          <div className="wrap-anywhere">
            <DialogDescription>
              Choose where “{task?.title}” goes on the board.
            </DialogDescription>
          </div>
        </DialogHeader>
        {task ? (
          <MoveTaskForm
            key={task.id}
            task={task}
            columns={columns}
            onMove={(choice) => onMove(task, choice)}
            onPendingChange={(next) => {
              pending.current = next;
            }}
            onCancel={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
