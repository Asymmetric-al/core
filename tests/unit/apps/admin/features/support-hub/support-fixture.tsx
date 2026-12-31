import { z } from "zod";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import type { ReactNode } from "react";
import { onTestFinished, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { SupportNowProvider } from "../../../../../../apps/admin/features/support-hub/lib/now";
import type { SupportConversation } from "../../../../../../apps/admin/features/support-hub/types";

const staff = { id: "staff-user", email: "staff@example.test" };

export function supportQueries(client = new QueryClient()) {
  const fetchSupport = vi.fn(
    async (path: string, _init: RequestInit): Promise<Response> => {
      throw new Error(`Unexpected request to ${path}`);
    },
  );

  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    if (path === "/api/auth/session") {
      return Promise.resolve(Response.json({ user: staff }));
    }

    return fetchSupport(path, init);
  });
  onTestFinished(() => {
    client.clear();
    vi.unstubAllGlobals();
  });

  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  }

  function staffWrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <MCProvider
          initialState={createMCBootstrapState({
            userId: staff.id,
            email: staff.email,
            tenantId: "tenant-1",
            role: "staff",
          })}
        >
          <SupportNowProvider>{children}</SupportNowProvider>
        </MCProvider>
      </QueryClientProvider>
    );
  }

  return { client, wrapper, staffWrapper, fetchSupport };
}

export function supportWriteBody(init: RequestInit) {
  const body: unknown = JSON.parse(z.string().parse(init.body));

  return z.record(z.string(), z.unknown()).parse(body);
}

export function pendingSupportResponse() {
  const { promise, resolve } = Promise.withResolvers<Response>();

  return { promise, resolve };
}

const UNASSIGNED_PAGE_SIZE = 100;

export const UNASSIGNED_PATH = "/api/admin/support/conversations/unassigned";

export function isUnassignedRead(path: string) {
  return path === UNASSIGNED_PATH || path.startsWith(`${UNASSIGNED_PATH}?`);
}

export function unassignedAnswer(path: string, rows: SupportConversation[]) {
  const { searchParams } = new URL(path, "https://core.example.test");
  const status = searchParams.get("status");
  const inboxId = searchParams.get("inboxId");
  const labels = new Set(searchParams.getAll("label"));
  const term = searchParams.get("q")?.toLowerCase() ?? "";
  const start = Number(searchParams.get("cursor") ?? 0);
  const end = start + UNASSIGNED_PAGE_SIZE;

  const matching = rows
    .filter(
      (row) =>
        row.assignee === null &&
        row.status !== "resolved" &&
        (status === null || row.status === status) &&
        (inboxId === null || row.inboxId === inboxId) &&
        (labels.size === 0 ||
          row.labels.some(({ slug }) => labels.has(slug))) &&
        [row.subject, row.externalContactName, row.externalContactEmail]
          .join(" ")
          .toLowerCase()
          .includes(term),
    )
    .toSorted(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) ||
        left.id.localeCompare(right.id),
    );

  const having = (wanted: SupportConversation["status"]) =>
    matching.filter((row) => row.status === wanted).length;

  return Response.json({
    conversations: matching.slice(start, end),
    total: matching.length,
    byStatus: {
      open: having("open"),
      pending: having("pending"),
      snoozed: having("snoozed"),
    },
    nextCursor: end < matching.length ? String(end) : null,
  });
}
