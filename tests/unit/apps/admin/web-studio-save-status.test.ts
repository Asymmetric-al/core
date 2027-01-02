// @vitest-environment jsdom

import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { useEffect } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { loadWithLimits } from "../../../fixtures/cms-capacity";
import { WEB_STUDIO_REFUSAL_MESSAGES } from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import { openText } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-open-text";
import {
  askForMissedText,
  fieldRefusalSchema,
  holdSave,
  hurryRetry,
  LOST_ANSWER,
  readSaveResult,
  readSaveStatus,
  resetSaveStatus,
  settleSave,
  startSave,
  useOpenSaveStatus,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-save-status";

const KEY = "pages:one";
const NOW = Date.parse("2026-12-01T08:00:00.000Z");

const answered = (status: number, headers?: Record<string, string>) =>
  readSaveResult(new Response("{}", { headers, status }), false, null);

const SAVED = answered(200);
const FAILED = answered(503);

function current(key = KEY) {
  const status = readSaveStatus(key);
  assert(status);

  return status;
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  renderHook(() => useOpenSaveStatus(KEY));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("FR-88: what one answer means", () => {
  const field = { errors: [{ data: { errors: [{ path: "title" }] } }] };
  const plain = { errors: [{ message: "No." }] };

  it.each([
    [200, {}, { kind: "saved" }, false],
    [400, field, { kind: "invalid" }, false],
    [400, plain, { kind: "stopped", noticed: false, reason: "refused" }, false],
    [401, plain, { kind: "ended", noticed: false }, false],
    [403, plain, { kind: "stopped", noticed: false, reason: "access" }, false],
    [404, plain, { kind: "stopped", noticed: false, reason: "missing" }, false],
    [408, plain, { kind: "retrying", cause: "server" }, false],
    [409, plain, { kind: "stopped", noticed: false, reason: "refused" }, false],
    [
      413,
      plain,
      { kind: "stopped", noticed: false, reason: "too_large" },
      false,
    ],
    [418, plain, { kind: "stopped", noticed: false, reason: "refused" }, false],
    [422, field, { kind: "stopped", noticed: false, reason: "refused" }, false],
    [425, plain, { kind: "retrying", cause: "server" }, false],
    [429, plain, { kind: "retrying", cause: "server" }, false],
    [500, plain, { kind: "retrying", cause: "server" }, true],
    [503, field, { kind: "retrying", cause: "server" }, true],
  ])("reads a %i with %j", (status, answer, outcome, isUnknown) => {
    expect(
      readSaveResult(
        new Response(null, { status }),
        fieldRefusalSchema.safeParse(answer).success,
        null,
      ),
    ).toEqual({ isUnknown, outcome, retryAfterMs: 0 });
  });

  it.each(Object.keys(WEB_STUDIO_REFUSAL_MESSAGES))(
    "leaves the words to Core's own notice after the refusal %s, whatever its status",
    (refusal) => {
      expect(
        [401, 403, 409].map(
          (status) =>
            readSaveResult(new Response(null, { status }), false, refusal)
              .outcome,
        ),
      ).toEqual([
        { kind: "ended", noticed: true },
        { kind: "stopped", noticed: true, reason: refusal },
        { kind: "stopped", noticed: true, reason: refusal },
      ]);
    },
  );

  it.each([
    ["30", 30_000],
    [new Date(NOW + 45_000).toUTCString(), 45_000],
    [new Date(NOW - 45_000).toUTCString(), 0],
    ["-5", 0],
    ["86400", 300_000],
    ["soon", 0],
  ])("waits for Retry-After %s, never longer than 5 minutes", (value, wait) => {
    expect(answered(503, { "retry-after": value }).retryAfterMs).toBe(wait);
  });

  it.each([
    ["30", 30_000],
    ["9999", 60_000],
  ])(
    "still waits for Retry-After %s when the longest wait is broken, up to its own longest step",
    async (seconds, wait) => {
      const { saveRetryDelay } = await loadWithLimits(
        [["save.retryTime", 0]],
        () =>
          import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-save-status"),
      );

      expect(saveRetryDelay(503, new Headers({ "retry-after": seconds }))).toBe(
        wait,
      );
    },
  );
});

describe("FR-88: which answer decides", () => {
  it.each([
    ["saved", FAILED, SAVED],
    ["retrying", SAVED, FAILED],
  ])(
    "keeps %s from the save that started last when an older answer arrives after it",
    (kind, older, newer) => {
      const first = startSave(KEY, "one");
      const second = startSave(KEY, "two");
      settleSave(KEY, second, newer);
      settleSave(KEY, first, older);

      expect(current()).toMatchObject({
        attempt: second,
        failures: kind === "retrying" ? 1 : 0,
        outcome: { kind },
        sentText: "two",
      });
      expect(current().inFlight.size).toBe(0);
    },
  );

  it("remembers a lost answer through later failures, and forgets it once a save succeeds", () => {
    const send = (result: typeof SAVED) =>
      settleSave(KEY, startSave(KEY, null), result);

    send(LOST_ANSWER);
    send(answered(429));
    expect(current().isOutcomeUnknown).toBe(true);
    send(SAVED);
    expect(current().isOutcomeUnknown).toBe(false);
    send(answered(429));
    expect(current().isOutcomeUnknown).toBe(false);
  });

  it("starts clean after a newer save is loaded, yet still counts the request in flight", () => {
    settleSave(KEY, startSave(KEY, "one"), FAILED);
    const waiting = startSave(KEY, "two");
    resetSaveStatus(KEY);

    expect(current()).toMatchObject({
      failures: 0,
      inFlight: new Map([[waiting, "two"]]),
      outcome: { kind: "none" },
      sentText: null,
    });
    settleSave(KEY, waiting, SAVED);
    expect(current().outcome.kind).toBe("saved");
  });

  it("forgets a document when its last editor closes, and ignores the answer that comes after", () => {
    const other = "pages:two";
    const first = renderHook(() => useOpenSaveStatus(other));
    const second = renderHook(() => useOpenSaveStatus(other));
    const attempt = startSave(other, "typed");
    first.unmount();
    expect(current(other).sentText).toBe("typed");

    second.unmount();
    settleSave(other, attempt, FAILED);
    expect(readSaveStatus(other)).toBeNull();
  });
});

describe("FR-88: text the last save did not send", () => {
  const form = { title: "one" };

  function save(during: () => void) {
    const attempt = startSave(KEY, JSON.stringify(form));
    vi.advanceTimersByTime(100);
    during();
    settleSave(KEY, attempt, SAVED);

    return current().hasUnsentText;
  }

  const rewrite = () => {
    form.title += "!";
  };

  const typeMore = () => {
    fireEvent.keyDown(document.body, { key: "a" });
    rewrite();
  };

  beforeEach(() => {
    form.title = "one";
    renderHook(() =>
      useEffect(() => openText(KEY, () => ({ ...form, updatedAt: NOW })), []),
    );
  });

  it("asks for at most three saves in a row that no person caused", () => {
    expect([1, 2, 3, 4, 5].map(() => save(rewrite))).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it("counts from the start again after a save that held everything", () => {
    for (let round = 0; round < 5; round += 1) {
      save(rewrite);
    }

    expect(save(() => undefined)).toBe(false);
    expect(save(rewrite)).toBe(true);
  });

  it("never stops asking while a person types", () => {
    expect([1, 2, 3, 4, 5, 6].map(() => save(typeMore))).not.toContain(false);
  });

  it("remembers unsent text until a save that holds it is accepted, also when that save has started", () => {
    const first = startSave(KEY, JSON.stringify(form));
    typeMore();
    const second = startSave(KEY, JSON.stringify(form));
    settleSave(KEY, first, SAVED);
    expect(current().hasUnsentText).toBe(true);

    const third = startSave(KEY, JSON.stringify(form));
    expect(current().hasUnsentText).toBe(true);
    settleSave(KEY, second, SAVED);
    settleSave(KEY, third, SAVED);
    expect(current().hasUnsentText).toBe(false);

    save(typeMore);
    const holdsIt = startSave(KEY, JSON.stringify(form));
    expect(current().hasUnsentText).toBe(true);
    settleSave(KEY, holdsIt, SAVED);
    expect(current().hasUnsentText).toBe(false);
  });

  it("leaves unsent text to the next try once the last save on its way fails", () => {
    save(typeMore);
    const early = startSave(KEY, JSON.stringify(form));
    const late = startSave(KEY, JSON.stringify(form));
    settleSave(KEY, early, FAILED);
    expect(current().hasUnsentText).toBe(true);
    settleSave(KEY, late, FAILED);
    expect(current().hasUnsentText).toBe(false);
    expect(current().outcome.kind).toBe("retrying");
  });

  it("leaves unsent text to the next try once the last save on its way is held", () => {
    save(typeMore);
    const refused = startSave(KEY, JSON.stringify(form));
    const queued = startSave(KEY, JSON.stringify(form));
    settleSave(KEY, refused, FAILED);
    expect(current().hasUnsentText).toBe(true);
    expect(holdSave(KEY, queued)).toBe(true);
    expect(current().hasUnsentText).toBe(false);
    expect(current().outcome.kind).toBe("retrying");
  });

  it("asks for text nobody sent: other than the last save held, or typed before any save", () => {
    const isAskedFor = () => {
      askForMissedText(KEY);

      return current().hasUnsentText;
    };

    save(() => undefined);
    expect(isAskedFor()).toBe(false);
    typeMore();
    expect(isAskedFor()).toBe(true);

    const attempt = startSave(KEY, JSON.stringify(form));
    settleSave(KEY, attempt, SAVED);
    typeMore();
    const onItsWay = startSave(KEY, JSON.stringify({ title: "one" }));
    expect(isAskedFor()).toBe(false);
    settleSave(KEY, onItsWay, FAILED);

    resetSaveStatus(KEY);
    expect(isAskedFor()).toBe(true);
  });

  it("asks for nothing when the save failed, when no text was sent, and once the editor is closed", () => {
    settleSave(KEY, startSave(KEY, '{"title":"two"}'), FAILED);
    expect(current().hasUnsentText).toBe(false);
    settleSave(KEY, startSave(KEY, null), SAVED);
    expect(current().hasUnsentText).toBe(false);

    cleanup();
    renderHook(() => useOpenSaveStatus(KEY));
    expect(save(rewrite)).toBe(false);
  });
});

describe("FR-88: when the next try is due", () => {
  it.each([
    [0, 4000],
    [0.5, 5000],
    [1, 6000],
  ])("moves the wait by at most a fifth (random %f)", (random, wait) => {
    vi.spyOn(Math, "random").mockReturnValue(random);
    settleSave(KEY, startSave(KEY, null), FAILED);
    expect(current().retry.at - NOW).toBe(wait);
  });

  it("waits as long as the server asks when that is longer than its own wait, and no less than its own", () => {
    const wait = (seconds: string) => {
      settleSave(
        KEY,
        startSave(KEY, null),
        answered(503, { "retry-after": seconds }),
      );

      return current().retry.at - NOW;
    };

    expect(wait("30")).toBe(30_000);
    expect(wait("1")).toBe(10_000);
  });

  it("does not move the wait for a save that is not due again", () => {
    settleSave(KEY, startSave(KEY, null), answered(403));
    const before = current();
    hurryRetry(KEY);
    expect(current()).toBe(before);
  });
});
