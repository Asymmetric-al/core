import "virtual:base-ui-styles";

import { createRoot } from "react-dom/client";

import { EmailSettings } from "../../../apps/admin/features/support-hub/components/address/EmailSettings";
import { ConfirmProvider } from "../../../apps/admin/features/support-hub/components/workspace/confirm-provider";
import { SupportNowProvider } from "../../../apps/admin/features/support-hub/lib/now";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";

import { SETUP_ID } from "../../unit/apps/admin/features/support-hub/address-fixture";

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Fixture root is missing");
}

createRoot(root).render(
  <QueryClientProvider client={new QueryClient()}>
    <SupportNowProvider>
      <ConfirmProvider>
        <main id="support-address">
          <h1 className="sr-only">Email settings</h1>
          <EmailSettings setupId={SETUP_ID} />
        </main>
      </ConfirmProvider>
    </SupportNowProvider>
  </QueryClientProvider>,
);
