import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createRoot } from "react-dom/client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppShell } from "../../../apps/missionary/components/app-shell";

window.fetch = async () =>
  Response.json({ error: "Fixture has no API" }, { status: 503 });

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

createRoot(root).render(
  <QueryClientProvider client={client}>
    <PathnameContext value="/tasks">
      <AppShell role="missionary" title="Tasks" tenantName="Give Hope">
        <h2>Tasks due this week</h2>
        <button type="button">Add task</button>
      </AppShell>
    </PathnameContext>
  </QueryClientProvider>,
);
