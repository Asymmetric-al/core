"use client";

import {
  createContext,
  createElement,
  useContext,
  useSyncExternalStore,
} from "react";

import type { ReactNode } from "react";

const emptySubscribe = () => () => undefined;

/**
 * False on the server and during the hydration render, true once the client
 * owns the tree. Backed by useSyncExternalStore, so the switch never produces
 * a hydration mismatch and never flashes after paint the way an effect would.
 */
export function useIsHydrated(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
}

export interface LocaleFormatEnvironment {
  /** BCP 47 locale, or `undefined` for the browser default. */
  locale: string | undefined;
  /** IANA time zone, or `undefined` for the browser default. */
  timeZone: string | undefined;
}

/**
 * Deterministic environment used for the server render and the matching
 * hydration render, so both produce identical text regardless of the host's
 * locale or time zone.
 */
export const SERVER_FORMAT_ENVIRONMENT: LocaleFormatEnvironment = {
  locale: "en-US",
  timeZone: "UTC",
};

const BROWSER_FORMAT_ENVIRONMENT: LocaleFormatEnvironment = {
  locale: undefined,
  timeZone: undefined,
};

export type DateInput = Date | string | number;

export interface LocaleFormatters {
  /** True once formatting reflects the visitor's own locale and time zone. */
  readonly hydrated: boolean;
  /** Same output shape as `Date#toLocaleDateString()` unless options are given. */
  formatDate: (
    value: DateInput,
    options?: Intl.DateTimeFormatOptions,
  ) => string;
  /** Same output shape as `Date#toLocaleString()` unless options are given. */
  formatDateTime: (
    value: DateInput,
    options?: Intl.DateTimeFormatOptions,
  ) => string;
  /** Same output shape as `Date#toLocaleTimeString()` unless options are given. */
  formatTime: (
    value: DateInput,
    options?: Intl.DateTimeFormatOptions,
  ) => string;
  /** A cached formatter for callers that already own an options object. */
  dateTimeFormat: (options: Intl.DateTimeFormatOptions) => Intl.DateTimeFormat;
}

const DATE_DEFAULTS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "numeric",
  day: "numeric",
};

const TIME_DEFAULTS: Intl.DateTimeFormatOptions = {
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
};

const DATE_TIME_DEFAULTS: Intl.DateTimeFormatOptions = {
  ...DATE_DEFAULTS,
  ...TIME_DEFAULTS,
};

// Intl.DateTimeFormat construction is expensive; reuse per environment/options.
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getDateTimeFormat(
  environment: LocaleFormatEnvironment,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const resolved: Intl.DateTimeFormatOptions = {
    ...options,
    timeZone: options.timeZone ?? environment.timeZone,
  };

  const key = JSON.stringify([environment.locale ?? null, resolved]);
  let formatter = formatterCache.get(key);

  if (!formatter) {
    formatter = new Intl.DateTimeFormat(environment.locale, resolved);
    formatterCache.set(key, formatter);
  }

  return formatter;
}

function toDate(value: DateInput): Date {
  return value instanceof Date ? value : new Date(value);
}

/** Calendar-only ISO dates must not inherit the visitor time zone. */
const DATE_ONLY_ISO = /^\d{4}-\d{2}-\d{2}$/;

function isDateOnlyIso(value: DateInput): value is string {
  return typeof value === "string" && DATE_ONLY_ISO.test(value);
}

/**
 * `YYYY-MM-DD` is a calendar day, not a UTC-midnight instant. Force UTC unless
 * the caller already chose a time zone, so visitor-TZ formatters keep Jan 5
 * instead of rolling it back to Jan 4 in America/Los_Angeles.
 */
function resolveDateOptions(
  value: DateInput,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormatOptions {
  if (isDateOnlyIso(value) && options.timeZone === undefined) {
    return { ...options, timeZone: "UTC" };
  }

  return options;
}

function formatWith(
  environment: LocaleFormatEnvironment,
  value: DateInput,
  options: Intl.DateTimeFormatOptions,
): string {
  const date = toDate(value);

  // Mirror Date#toLocale*String(), which never throws on invalid input.
  if (Number.isNaN(date.getTime())) {
    return "Invalid Date";
  }

  return getDateTimeFormat(environment, options).format(date);
}

/** Build formatters bound to one environment (exported for tests and non-hook callers). */
export function createLocaleFormatters(
  environment: LocaleFormatEnvironment,
  hydrated: boolean,
): LocaleFormatters {
  return {
    hydrated,
    formatDate: (value, options) =>
      formatWith(
        environment,
        value,
        resolveDateOptions(value, options ?? DATE_DEFAULTS),
      ),
    formatDateTime: (value, options) =>
      formatWith(environment, value, options ?? DATE_TIME_DEFAULTS),
    formatTime: (value, options) =>
      formatWith(environment, value, options ?? TIME_DEFAULTS),
    dateTimeFormat: (options) => getDateTimeFormat(environment, options),
  };
}

const SERVER_FORMATTERS = createLocaleFormatters(
  SERVER_FORMAT_ENVIRONMENT,
  false,
);

export function formatGiftDay(value: string | null | undefined): string | null {
  return value && !Number.isNaN(toDate(value).getTime())
    ? SERVER_FORMATTERS.formatDate(value, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : null;
}

const BROWSER_FORMATTERS = createLocaleFormatters(
  BROWSER_FORMAT_ENVIRONMENT,
  true,
);

const LocaleFormatContext = createContext<LocaleFormatters | null>(null);

export function LocaleFormatProvider({
  value,
  children,
}: {
  value: LocaleFormatters;
  children: ReactNode;
}) {
  return createElement(LocaleFormatContext.Provider, { value }, children);
}

/**
 * Locale- and time-zone-aware date formatting that is safe to call during
 * render. The server render and the hydration render use a fixed
 * en-US/UTC environment (identical text on both sides); the very next client
 * render switches to the visitor's locale and time zone.
 */
export function useLocaleFormat(): LocaleFormatters {
  const override = useContext(LocaleFormatContext);
  const hydrated = useIsHydrated();

  return override ?? (hydrated ? BROWSER_FORMATTERS : SERVER_FORMATTERS);
}
