import { JSDOM } from "jsdom";

export function directoryLinks(html) {
  const doc = JSDOM.fragment(html);

  return {
    images: Array.from(doc.querySelectorAll("img[src]"), (img) => ({
      src: String(img.getAttribute("src")),
      lazy: img.getAttribute("loading")?.toLowerCase() === "lazy",
    })),
    hasPrivacyLink: Boolean(doc.querySelector('a[href="/privacy"]')),
  };
}
