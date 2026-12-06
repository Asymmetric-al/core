import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ParkedProviderWorkPanel } from "../../../apps/admin/app/(app)/contributions/needs-attention-panel";

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <ParkedProviderWorkPanel />
  </QueryClientProvider>,
);
