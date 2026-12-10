import { JSDOM } from "jsdom";

export function directoryLinks(html) {
  const doc = JSDOM.fragment(html);
  return {
    images: Array.from(doc.querySelectorAll("img[src]"), (img) =>
      String(img.getAttribute("src")),
    ),
    hasPrivacyLink: Boolean(doc.querySelector('a[href="/privacy"]')),
  };
}
