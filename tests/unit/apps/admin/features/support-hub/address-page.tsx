import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import { configure, render } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ReactElement } from "react";
import { vi } from "vitest";

import type { RouteBody } from "../../../../../../apps/admin/features/mission-control/route-answer";
import { NuqsTestingAdapter } from "../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { supportQueries, supportWriteBody } from "./support-fixture";

configure({
  asyncUtilTimeout: 10_000,
  defaultIgnore: "script, style, [data-ui-sdk-announcer]",
});

export type Answer = () => Promise<Response>;

export const answers =
  (body: RouteBody): Answer =>
  async () =>
    Response.json(body);

export const lost: Answer = async () => {
  throw new TypeError("The connection was lost");
};

export const refuses =
  (status: number, body: RouteBody): Answer =>
  async () =>
    Response.json(body, {
      status,
      headers: { [ROUTE_REFUSAL_HEADER]: "1" },
    });

export const conflict = (code: string, details: RouteBody = {}, error = code) =>
  refuses(409, { error, code, details });

export function openAddressPage(
  page: ReactElement,
  {
    reads,
    writes = [],
    search = "",
  }: { reads: Record<string, Answer>; writes?: Answer[]; search?: string },
) {
  const { fetchSupport, staffWrapper: Staff, client } = supportQueries();

  const sent: { path: string; body: ReturnType<typeof supportWriteBody> }[] =
    [];

  const asked: string[] = [];
  const shown: string[] = [];

  fetchSupport.mockImplementation(async (path, init) => {
    if (init.method === "POST") {
      sent.push({ path, body: supportWriteBody(init) });
      const answer = writes.shift();

      if (!answer) {
        throw new Error(`Unexpected change: ${path}`);
      }

      return await answer();
    }

    asked.push(path);
    const read = reads[path];

    if (!read) {
      throw new Error(`Unexpected request: ${path}`);
    }

    return await read();
  });

  const router = {
    back: vi.fn<() => void>(),
    bfcacheId: "support-address-test",
    forward: vi.fn<() => void>(),
    prefetch: vi.fn<() => void>(),
    push: vi.fn<(href: string) => void>(),
    refresh: vi.fn<() => void>(),
    replace: vi.fn<(href: string) => void>(),
  };

  const view = render(page, {
    wrapper: ({ children }) => (
      <NuqsTestingAdapter
        searchParams={search}
        hasMemory
        onUrlUpdate={({ queryString }) => {
          shown.push(queryString);
        }}
      >
        <AppRouterContext value={router}>
          <Staff>{children}</Staff>
        </AppRouterContext>
      </NuqsTestingAdapter>
    ),
  });

  return { ...view, asked, client, reads, router, sent, shown, writes };
}
