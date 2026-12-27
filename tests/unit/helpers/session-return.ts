import type { JSDOM } from "jsdom";
import { assert } from "vitest";

import {
  continueSession,
  holdsSession,
  registerSessionHolder,
} from "@asym/database/session-hold";
import { registerUnsavedWork } from "@asym/database/unsaved-work";

declare const jsdom: JSDOM;

export function sessionEndsAndThePersonReturns(): void {
  const name = "asym-session-end";
  const nothing = () => undefined;
  const release = registerSessionHolder({ cover: nothing, wipe: nothing });
  const forgetWork = registerUnsavedWork(() => true);

  jsdom.cookieJar.setCookieSync(
    `${name}=expired.signal.${Date.now()}; path=/`,
    document.URL,
  );
  assert.isTrue(holdsSession("signal"));
  continueSession("signal");
  jsdom.cookieJar.setCookieSync(`${name}=; max-age=0; path=/`, document.URL);
  forgetWork();
  release();
}
