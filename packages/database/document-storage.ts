import { getDocumentScope } from "./document-scope";

export {
  clearScopedBrowserStorage,
  type ClearScopedBrowserStorageOptions,
} from "./document-storage-cleanup";

/**
 * A key in browser storage for this document's person and tenant (plan 5.2,
 * "The browser data layer is scoped…": keys in browser storage carry the
 * document's person and tenant, because storage outlives the document load
 * that switching organization performs; WP2b, AL-2675). Without a scope,
 * nothing is stored or read: browser storage outlives the document load that
 * leaves the tenant, so an unscoped key would belong to every person and
 * organization on this browser.
 */
export function documentStorageKey(base: string): string | null {
  const scope = getDocumentScope();

  return scope ? `${base}::${scope.userId}::${scope.tenantId}` : null;
}
