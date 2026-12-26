import { vi } from "vitest";

export function observeNavigation(
  loadDocument: (href: string, options: { replace: boolean }) => void,
  reloadDocument: () => void,
) {
  const location = window.location;

  const navigation = {
    get pathname() {
      return location.pathname;
    },
    get origin() {
      return location.origin;
    },
    get href() {
      return location.href;
    },
    reload: reloadDocument,
    assign: (href: string) => loadDocument(href, { replace: false }),
    replace: (href: string) => loadDocument(href, { replace: true }),
  };

  vi.stubGlobal(
    "window",
    Object.create(window, { location: { value: navigation } }),
  );
}
