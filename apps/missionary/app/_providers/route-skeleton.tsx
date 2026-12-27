"use client";

import { useRoutePathname } from "@asym/auth/tenant-navigation";

import { WorkspaceSkeleton } from "./workspace-skeleton";
import AnalyticsLoading from "../analytics/loading";
import TasksLoading from "../tasks/loading";

import type { ReactNode } from "react";

/**
 * The workspace routes with a skeleton of their own: their `loading.tsx`,
 * which holds no tenant. Matched on the whole route path; a route below one
 * of them has its own layout and gets the generic skeleton.
 */
const ROUTE_SKELETONS: ReadonlyMap<string, ReactNode> = new Map([
  ["/tasks", <TasksLoading key="/tasks" />],
  ["/analytics", <AnalyticsLoading key="/analytics" />],
]);

export function RouteSkeleton() {
  const route = useRoutePathname();
  const own = ROUTE_SKELETONS.get(route);

  if (own === undefined) {
    return <WorkspaceSkeleton />;
  }

  return <WorkspaceSkeleton route={route}>{own}</WorkspaceSkeleton>;
}
