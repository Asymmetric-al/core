import { useId } from "react";

import { cn } from "@asym/ui/lib/utils";

import { Badge } from "../shadcn/badge";
import { ButtonLink } from "../shadcn/button";
import { Item, ItemActions, ItemContent, ItemTitle } from "../shadcn/item";

import type { ComponentProps, ReactElement, ReactNode } from "react";

const BADGE_VARIANTS = {
  neutral: "secondary",
  info: "info",
  success: "success",
  warning: "warning",
  destructive: "destructive-subtle",
} as const;

export type TaskListStatus = {
  tone: keyof typeof BADGE_VARIANTS;
  icon: ReactElement;
  text: string;
};

export type TaskListTask = {
  key: string;
  title: string;
  summary: string;
  status: TaskListStatus;
  updated: ReactNode;
} & (
  | { link: { text: string; render: ReactElement }; blockedReason?: never }
  | { link?: never; blockedReason: string }
);

export type TaskListGroup = {
  key: string;
  title: string;
  tasks: readonly TaskListTask[];
};

function TaskListItem({ task }: { task: TaskListTask }) {
  const titleId = useId();

  return (
    <Item variant="outline" render={<li />}>
      <ItemContent className="min-w-0 basis-60">
        <ItemTitle id={titleId}>{task.title}</ItemTitle>
        <Badge variant={BADGE_VARIANTS[task.status.tone]}>
          <span aria-hidden="true" className="flex [&>svg]:size-3">
            {task.status.icon}
          </span>
          {task.status.text}
        </Badge>
        {task.blockedReason === undefined ? null : (
          <p className="wrap-anywhere">{task.blockedReason}</p>
        )}
        <p className="text-muted-foreground wrap-anywhere">{task.summary}</p>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {task.updated}
        </p>
      </ItemContent>
      {task.link ? (
        <ItemActions>
          <ButtonLink
            variant="outline"
            size="sm"
            render={task.link.render}
            aria-describedby={titleId}
          >
            {task.link.text}
          </ButtonLink>
        </ItemActions>
      ) : null}
    </Item>
  );
}

function TaskListSection({
  group,
  headingLevel,
}: {
  group: TaskListGroup;
  headingLevel: 2 | 3 | 4;
}) {
  const headingId = useId();
  const Heading = `h${headingLevel}` as const;

  return (
    <div data-slot="task-list-group" className="flex flex-col gap-3">
      <Heading id={headingId} className="text-base font-semibold">
        {group.title}
      </Heading>
      <ul aria-labelledby={headingId} className="flex flex-col gap-2">
        {group.tasks.map((task) => (
          <TaskListItem key={task.key} task={task} />
        ))}
      </ul>
    </div>
  );
}

export type TaskListProps = Omit<ComponentProps<"div">, "children"> & {
  groups: readonly TaskListGroup[];
  headingLevel?: 2 | 3 | 4;
};

export function TaskList({
  groups,
  headingLevel = 2,
  className,
  ...props
}: TaskListProps) {
  return (
    <div
      data-slot="task-list"
      className={cn("flex flex-col gap-6", className)}
      {...props}
    >
      {groups.map((group) => (
        <TaskListSection
          key={group.key}
          group={group}
          headingLevel={headingLevel}
        />
      ))}
    </div>
  );
}
