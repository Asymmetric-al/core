import { expectTypeOf } from "vitest";

import type { publicLocaleCacheTag } from "../src/cms/public/cache-tags";
import type {
  CheckoutHandoff,
  checkoutHandoffSearchParams,
} from "../src/cms/public/checkout-handoff";
import type { PublicRequestContext } from "../src/cms/public/context";
import type {
  PublicPageTypeConfig,
  PublishedContentReader,
} from "../src/cms/public/reader";
import type {
  SerializedPublicNavigation,
  SerializedPublicPage,
  SerializedPublicUpdate,
} from "../src/cms/public/serialized";
import type {
  serializePublicNavigation,
  serializePublicPage,
  serializePublicUpdate,
} from "../src/cms/public/serializer";

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- The public serializers must accept every unvalidated document, including unknown fields AL-2728
type SourceDocument = Record<string, unknown>;

type PublicInput = Parameters<typeof serializePublicPage>;

expectTypeOf<PublicInput["length"]>().toEqualTypeOf<2>();

expectTypeOf<PublicInput[0]>().toEqualTypeOf<PublicRequestContext>();

expectTypeOf<PublicInput[1]>().toEqualTypeOf<SourceDocument>();

expectTypeOf<
  Parameters<typeof serializePublicNavigation>
>().toEqualTypeOf<PublicInput>();

expectTypeOf<
  Parameters<typeof serializePublicUpdate>
>().toEqualTypeOf<PublicInput>();

expectTypeOf<
  ReturnType<typeof serializePublicPage>
>().toEqualTypeOf<SerializedPublicPage>();

expectTypeOf<
  ReturnType<typeof serializePublicNavigation>
>().toEqualTypeOf<SerializedPublicNavigation>();

expectTypeOf<
  ReturnType<typeof serializePublicUpdate>
>().toEqualTypeOf<SerializedPublicUpdate>();

expectTypeOf<typeof publicLocaleCacheTag>().toEqualTypeOf<
  (context: PublicRequestContext, locale: string | null) => string | null
>();

expectTypeOf<typeof checkoutHandoffSearchParams>().toEqualTypeOf<
  (context: PublicRequestContext, handoff: CheckoutHandoff) => URLSearchParams
>();

export const eventPage = {
  key: "event-page",
  collection: "event-pages",
  lookupField: "slug",
  operationalReferenceKind: "event",
} satisfies PublicPageTypeConfig;

export const reader: PublishedContentReader = {
  async getPublishedPage(context, query) {
    expectTypeOf(context).toEqualTypeOf<PublicRequestContext>();
    expectTypeOf(query.pageType).toEqualTypeOf<string>();

    return { status: "not-found" };
  },
  async getNavigation(context) {
    expectTypeOf(context).toEqualTypeOf<PublicRequestContext>();

    return { status: "found", navigation: null, tenant: { slug: null } };
  },
  async getUpdates(context, query) {
    expectTypeOf(context).toEqualTypeOf<PublicRequestContext>();
    expectTypeOf(query?.limit).toEqualTypeOf<number | undefined>();

    return { status: "found", updates: [], tenant: { slug: "t" } };
  },
};

export function assertReaderContext(context: PublicRequestContext) {
  expectTypeOf(reader.getPublishedPage).toBeCallableWith(context, {
    pageType: "page",
    key: "home",
  });
  expectTypeOf(reader.getNavigation).toBeCallableWith(context);
  expectTypeOf(reader.getUpdates).toBeCallableWith(context, {});
}
