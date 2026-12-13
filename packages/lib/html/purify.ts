import createDOMPurify from "dompurify";
import { JSDOM } from "jsdom";

export function purifyFor(window: Parameters<typeof createDOMPurify>[0]) {
  const purify = createDOMPurify(window);

  if (!purify.isSupported) {
    throw new Error(
      "DOMPurify does not support this window, so it would return HTML unchanged; the server sanitizer refuses to load.",
    );
  }

  return purify;
}

const purify = purifyFor(new JSDOM("<!DOCTYPE html>").window);

export default purify;
