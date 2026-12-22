"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { resolveMissionControlHref } from "@asym/lib/mission-control/routes";
import { WORKFLOWS } from "@asym/lib/mission-control/tiles";
import { buttonVariants } from "@asym/ui/components/shadcn/button";

import { getIcon } from "../icon-map";

import type { QuickAction, Role, Tile } from "@asym/lib/mission-control/types";

type QuickActionRef = { tileId: string; actionIndex: number };

type HomeAction = QuickAction & { description?: string };

const ROLE_QUICK_ACTIONS = new Map<string, QuickActionRef[]>(
  Object.entries({
    finance: [
      { tileId: "contributions", actionIndex: 0 },
      { tileId: "admin", actionIndex: 0 },
      { tileId: "reports", actionIndex: 0 },
      { tileId: "pdf", actionIndex: 0 },
    ],
    fundraising: [
      { tileId: "crm", actionIndex: 0 },
      { tileId: "email", actionIndex: 0 },
      { tileId: "crm", actionIndex: 2 },
      { tileId: "reports", actionIndex: 0 },
    ],
    mobilizers: [
      { tileId: "mobilize", actionIndex: 0 },
      { tileId: "crm", actionIndex: 0 },
      { tileId: "automations", actionIndex: 0 },
      { tileId: "tasks", actionIndex: 0 },
    ],
    member_care: [
      { tileId: "care", actionIndex: 0 },
      { tileId: "care", actionIndex: 1 },
      { tileId: "support", actionIndex: 0 },
      { tileId: "crm", actionIndex: 0 },
    ],
    // Events itself is not connected yet, so its staff start in giving.
    events: [
      { tileId: "contributions", actionIndex: 0 },
      { tileId: "reports", actionIndex: 0 },
      { tileId: "crm", actionIndex: 0 },
      { tileId: "tasks", actionIndex: 0 },
    ],
    staff: [
      { tileId: "crm", actionIndex: 0 },
      { tileId: "crm", actionIndex: 1 },
      { tileId: "crm", actionIndex: 2 },
      { tileId: "web-studio", actionIndex: 0 },
    ],
    admin: [
      { tileId: "crm", actionIndex: 0 },
      { tileId: "contributions", actionIndex: 0 },
      { tileId: "reports", actionIndex: 0 },
      { tileId: "admin", actionIndex: 0 },
    ],
  }),
);

export function getHomeTasks(role: Role, visibleTiles: readonly Tile[]) {
  const tiles = new Map(visibleTiles.map((tile) => [tile.id, tile]));

  const remainingTasks = new Map(
    WORKFLOWS.filter((workflow) => tiles.has(workflow.primaryTile)).map(
      (workflow) => [resolveMissionControlHref(workflow.route), workflow],
    ),
  );

  const actionRefs =
    role === "staff" && tiles.has("care")
      ? [
          { tileId: "care", actionIndex: 0 },
          { tileId: "care", actionIndex: 1 },
          ...(ROLE_QUICK_ACTIONS.get("staff") ?? []),
        ]
      : (ROLE_QUICK_ACTIONS.get(role) ?? ROLE_QUICK_ACTIONS.get("staff") ?? []);

  const actions: HomeAction[] = [];

  for (const { tileId, actionIndex } of actionRefs) {
    const action = tiles.get(tileId)?.quickActions[actionIndex];

    if (!action || (action.roles && !action.roles.includes(role))) {
      continue;
    }

    const href = resolveMissionControlHref(action.href);
    const task = remainingTasks.get(href);
    remainingTasks.delete(href);
    actions.push({
      ...action,
      href,
      label: task?.title ?? action.label,
      description: task?.description,
    });

    if (actions.length === 4) {
      break;
    }
  }

  return { actions, workflows: [...remainingTasks.values()] };
}

export function QuickActionsRow({ actions }: { actions: HomeAction[] }) {
  return (
    <div className="flex flex-wrap gap-4">
      {actions.map((action) => {
        const Icon = action.icon ? getIcon(action.icon) : null;

        return (
          <Link
            key={action.href}
            href={action.href}
            title={action.description}
            className={buttonVariants({ variant: "outline" })}
          >
            {Icon && (
              <Icon
                aria-hidden="true"
                data-icon="inline-start"
                className="hidden sm:block"
              />
            )}
            {action.label}
          </Link>
        );
      })}
    </div>
  );
}
