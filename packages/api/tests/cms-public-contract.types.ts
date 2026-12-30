import { expectTypeOf } from "vitest";

import type {
  buildCheckoutHandoff,
  CheckoutHandoff,
  checkoutHandoffSearchParams,
} from "../src/cms/public/checkout-handoff";

type CheckoutSite = { siteId: string | null };

expectTypeOf<
  Parameters<typeof buildCheckoutHandoff>[0]
>().toEqualTypeOf<CheckoutSite>();

expectTypeOf<typeof checkoutHandoffSearchParams>().toEqualTypeOf<
  (context: CheckoutSite, handoff: CheckoutHandoff) => URLSearchParams
>();
