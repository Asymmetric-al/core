import { z } from "zod";

export function clearClipboardReset() {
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

  setCookieSync.call(
    cookieJar,
    "asym_clipboard_reset=; Path=/; Max-Age=0",
    document.URL,
    { http: false },
  );
}
