"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useRef, useState } from "react";

import { CHECKOUT_WORDS } from "./checkout-words";

type TurnstileRenderOptions = {
  sitekey: string;
  appearance: "interaction-only" | "always" | "execute";
  "refresh-expired": "auto" | "manual" | "never";
  callback: (token: string) => void;
  "expired-callback": () => void;
  "error-callback": () => boolean;
};

type TurnstileApi = {
  render: (
    element: HTMLElement,
    options: TurnstileRenderOptions,
  ) => string | undefined;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

export const TURNSTILE_RETRY_MS = 2000;
export const TURNSTILE_LOAD_ATTEMPTS = 3;

let loading: Promise<TurnstileApi | null> | null = null;

function loadOnce(): Promise<TurnstileApi | null> {
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }

  loading ??= new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;

    const failed = () => {
      script.remove();
      loading = null;
      resolve(null);
    };

    script.addEventListener("load", () => {
      if (window.turnstile) {
        resolve(window.turnstile);
      } else {
        failed();
      }
    });

    script.addEventListener("error", failed);
    document.head.append(script);
  });

  return loading;
}

async function loadTurnstile(
  active: () => boolean,
  _round: number,
): Promise<TurnstileApi | null> {
  for (let attempt = 1; attempt <= TURNSTILE_LOAD_ATTEMPTS; attempt += 1) {
    const api = await loadOnce();

    if (api || !active()) {
      return api;
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, TURNSTILE_RETRY_MS);
    });
  }

  return null;
}

export function CheckoutTurnstile({
  siteKey,
  onToken,
  resetSignal,
}: {
  siteKey: string;
  onToken: (token: string | null) => void;
  resetSignal: number;
}) {
  const container = useRef<HTMLDivElement>(null);
  const widget = useRef<string | undefined>(undefined);
  const api = useRef<TurnstileApi | null>(null);
  const [loadRound, setLoadRound] = useState(0);
  const [unloaded, setUnloaded] = useState(false);

  useEffect(() => {
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    loadTurnstile(() => active, loadRound)
      .then((turnstile) => {
        if (!active) {
          return null;
        }

        if (!turnstile) {
          setUnloaded(true);

          return null;
        }

        if (!container.current) {
          return null;
        }

        api.current = turnstile;
        widget.current = turnstile.render(container.current, {
          sitekey: siteKey,
          appearance: "interaction-only",
          "refresh-expired": "auto",
          callback: (token: string) => onToken(token),
          "expired-callback": () => onToken(null),
          "error-callback": () => {
            onToken(null);
            clearTimeout(retry);
            retry = setTimeout(() => {
              if (active) {
                turnstile.reset(widget.current);
              }
            }, TURNSTILE_RETRY_MS);

            return true;
          },
        });

        return null;
      })
      .catch(() => undefined);

    return () => {
      active = false;
      clearTimeout(retry);

      if (widget.current) {
        api.current?.remove(widget.current);
      }
    };
  }, [siteKey, onToken, loadRound]);

  useEffect(() => {
    if (resetSignal === 0 || !api.current) {
      return;
    }

    onToken(null);
    api.current.reset(widget.current);
  }, [resetSignal, onToken]);

  return (
    <div className="flex flex-col items-start">
      <div ref={container} className="min-h-0" />
      <div role="status" className="w-full">
        {unloaded ? (
          <Alert role="none">
            <AlertDescription>
              {CHECKOUT_WORDS.challengeUnloaded}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
      {unloaded ? (
        <div className="pt-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setUnloaded(false);
              setLoadRound((n) => n + 1);
            }}
          >
            Try the security check again
          </Button>
        </div>
      ) : null}
    </div>
  );
}
