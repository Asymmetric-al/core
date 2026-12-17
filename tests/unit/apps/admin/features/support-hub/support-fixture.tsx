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

const staff = { id: "staff-user", email: "staff@example.test" };

export function supportQueries() {
  const client = new QueryClient();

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
  let send: (response: Response) => void;

  const promise = new Promise<Response>((resolve) => {
    send = resolve;
  });

  return {
    promise,
    resolve(response: Response) {
      send(response);
    },
  };
}
