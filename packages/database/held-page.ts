import { askIfLive } from "./assignment-watch";
import { runDetached } from "./detached";
import { resumeHeldDocument, retireDocumentScope } from "./document-scope";
import { readBrowserSessionSignal } from "./document-session";
import { isSessionHeld, registerSessionHolder } from "./session-hold";
import { watchTyping } from "./unsaved-work";

const FIRST_RETRY_MS = 2000;
const LAST_RETRY_MS = 30_000;
const SESSION_CHECK_MS = 1500;
const RETURN_EVENTS = ["focus", "online", "pageshow"] as const;

export interface HeldPage {
  readonly cover: () => void;
  readonly stayCovered: () => void;
  readonly resume: () => void;
}

interface Question {
  readonly session: string;
  readonly asked: AbortController;
}

export function holdTypedPage(page: HeldPage): () => void {
  let question: Question | null = null;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let watching: AbortController | null = null;

  function stopAsking() {
    clearTimeout(retry);
    question?.asked.abort();
    question = null;
  }

  function stopWatching() {
    stopAsking();
    watching?.abort();
    watching = null;
  }

  function lookForReturn() {
    const session = isSessionHeld() ? readBrowserSessionSignal() : null;

    if (!session || document.visibilityState !== "visible") {
      stopAsking();

      return;
    }

    if (question?.session === session) {
      return;
    }

    stopAsking();

    const current = { session, asked: new AbortController() };
    question = current;

    const settle = async () => {
      const live = await askIfLive(current.asked.signal);

      if (question !== current) {
        return;
      }

      question = null;

      if (live && resumeHeldDocument(session)) {
        stopWatching();
        page.resume();
      } else if (live) {
        lookForReturn();
      } else if (isSessionHeld()) {
        page.stayCovered();
        retry = setTimeout(
          lookForReturn,
          Math.min(FIRST_RETRY_MS * 2 ** failures, LAST_RETRY_MS),
        );
        failures += 1;
      }
    };

    runDetached(settle());
  }

  function cover() {
    failures = 0;
    page.cover();

    const watch = new AbortController();
    const { signal } = watch;
    watching = watch;
    window.cookieStore?.addEventListener("change", lookForReturn, { signal });
    document.addEventListener("visibilitychange", lookForReturn, { signal });

    for (const event of RETURN_EVENTS) {
      window.addEventListener(event, lookForReturn, { signal });
    }

    if (window.cookieStore === undefined) {
      const checks = setInterval(lookForReturn, SESSION_CHECK_MS);
      signal.addEventListener("abort", () => clearInterval(checks));
    }

    lookForReturn();
  }

  const stopTyping = watchTyping();
  const release = registerSessionHolder({ cover, wipe: retireDocumentScope });

  return () => {
    stopWatching();
    release();
    stopTyping();
  };
}
