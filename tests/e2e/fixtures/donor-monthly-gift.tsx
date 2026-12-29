import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";

import { MonthlyGifts } from "../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/recurring-controls";
import { CheckoutPageClient } from "../../../apps/donor/app/(public)/(solid)/checkout/checkout-client";
import { readCheckoutLink } from "../../../apps/donor/app/(public)/(solid)/checkout/checkout-targets";

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

function Challenge({ onToken }: { onToken: (token: string | null) => void }) {
  useEffect(() => {
    onToken("fixture-token");
  }, [onToken]);

  return <span hidden />;
}

function Checkout() {
  return (
    <CheckoutPageClient
      challenge={Challenge}
      link={readCheckoutLink(
        Object.fromEntries(new URLSearchParams(window.location.search)),
      )}
      surface="donor_account"
      siteId={null}
      accountOrigin={null}
      websiteHost={null}
      websiteHomeName={null}
      accountLinks
      turnstileSiteKey=""
      signedInEmail="giver@example.test"
      signedInUserId="fixture-giver"
    />
  );
}

function Portal() {
  return (
    <main className="grid gap-4 p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">Recurring gifts</h1>
      <MonthlyGifts
        donorId="7a1c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e"
        hasLegacy={false}
      >
        <p>No recurring gifts</p>
      </MonthlyGifts>
    </main>
  );
}

createRoot(root).render(
  <QueryClientProvider client={client}>
    {window.location.pathname === "/checkout" ? <Checkout /> : <Portal />}
  </QueryClientProvider>,
);
