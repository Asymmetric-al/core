import "virtual:base-ui-styles";

import React from "react";
import { createRoot } from "react-dom/client";

import AdminPage from "../../../apps/admin/app/(app)/settings/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { MotionProvider } from "../../../packages/lib/motion-provider";
import { ThemeProvider } from "../../../packages/ui/lib/theme-provider";

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Fixture root is missing");
}

createRoot(root).render(
  <ThemeProvider
    attribute="class"
    forcedTheme="light"
    defaultTheme="light"
    enableSystem={false}
  >
    <MotionProvider>
      <main id="admin-availability-contracts">
        <QueryClientProvider client={new QueryClient()}>
          <AdminPage />
        </QueryClientProvider>
      </main>
    </MotionProvider>
  </ThemeProvider>,
);
