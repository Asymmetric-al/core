import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";

import { MonthlyGifts } from "../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/recurring-controls";

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

createRoot(root).render(
  <QueryClientProvider client={client}>
    <main className="grid gap-4 p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">Recurring gifts</h1>
      <MonthlyGifts
        donorId="7a1c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e"
        hasLegacy={false}
      >
        <p>No recurring gifts</p>
      </MonthlyGifts>
    </main>
  </QueryClientProvider>,
);
