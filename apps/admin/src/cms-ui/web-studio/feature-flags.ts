function isFlagEnabled(rawValue: string | undefined): boolean {
  if (rawValue === undefined || rawValue === "") {
    return true;
  }

  return rawValue !== "false" && rawValue !== "0";
}

/**
 * Kill-switch for the Mission Control–native Pages slice in Payload Web Studio.
 * When disabled, `Pages` uses stock Payload list/edit views (rollback).
 */
export function isNativePagesWebStudioEnabled(): boolean {
  return isFlagEnabled(process.env.CMS_WEB_STUDIO_NATIVE_PAGES);
}

export type NativeWebStudioRollout = Readonly<
  Record<"media" | "navigation" | "pages", string | undefined>
>;

export function readNativeWebStudioRollout(): NativeWebStudioRollout {
  return {
    media: process.env.CMS_WEB_STUDIO_NATIVE_MEDIA,
    navigation: process.env.CMS_WEB_STUDIO_NATIVE_NAVIGATION,
    pages: process.env.CMS_WEB_STUDIO_NATIVE_PAGES,
  };
}

/**
 * Collection-level rollout flags for additional Web Studio native slices.
 * Default to enabled so the native UI is opt-out per collection.
 */
export function isNativeCollectionWebStudioEnabled(
  collectionSlug: keyof NativeWebStudioRollout,
  rollout: NativeWebStudioRollout = readNativeWebStudioRollout(),
): boolean {
  return isFlagEnabled(rollout[collectionSlug]);
}
