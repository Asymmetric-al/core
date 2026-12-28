import { z } from "zod";

export function setBrowserCookie(cookie: string) {
  const {
    jsdom: { cookieJar },
  } = z
    .object({
      jsdom: z.object({ cookieJar: z.unknown() }),
    })
    .parse(globalThis);

  const { setCookieSync } = z
    .object({
      setCookieSync: z.function({
        input: [
          z.string(),
          z.string(),
          z.strictObject({ http: z.literal(false) }),
        ],
      }),
    })
    .parse(cookieJar);

  setCookieSync.call(cookieJar, cookie, document.URL, { http: false });
}

export function clearClipboardReset() {
  setBrowserCookie("asym_clipboard_reset=; Path=/; Max-Age=0");
}
