import "virtual:base-ui-styles";

import React from "react";
import { createRoot } from "react-dom/client";

import ResendSettingsPage from "../../../apps/admin/app/(app)/settings/integrations/resend/page-client";
import { StaffProofPrompt } from "../../../apps/admin/app/staff-proof-prompt";
import { Toaster } from "../../../packages/ui/components/shadcn/sonner";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Fixture root is missing");
}

createRoot(root).render(
  <QueryClientProvider client={new QueryClient()}>
    <main id="receiving-mail">
      <ResendSettingsPage />
    </main>
    <StaffProofPrompt />
    <Toaster />
  </QueryClientProvider>,
);
