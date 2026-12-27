import { z } from "zod";

const pinnedPreference = z.looseObject({
  value: z.looseObject({
    items: z.array(
      z.looseObject({
        id: z.union([z.string(), z.number()]),
        collectionSlug: z.string(),
      }),
    ),
  }),
});

export function readPinnedPost(init: RequestInit) {
  return pinnedPreference.parse(JSON.parse(z.string().parse(init.body)));
}

export function holdDocumentUpdate() {
  const { promise, resolve }: PromiseWithResolvers<void> =
    Promise.withResolvers();

  return { promise, resolve };
}
