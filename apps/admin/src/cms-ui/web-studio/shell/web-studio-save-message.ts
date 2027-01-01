import { isSessionHeld } from "@asym/database/session-hold";

import {
  isWebStudioRefusal,
  WEB_STUDIO_REFUSAL_MESSAGES,
} from "../../../cms/auth/web-studio-refusal";
import { LOST_ANSWER_MESSAGE } from "../../../cms/stale-document";

import type { WebStudioRefusal } from "../../../cms/auth/web-studio-refusal";
import type { SaveStopReason } from "./web-studio-save-status";

export const KEEP_THEN_RELOAD = "Copy anything you want to keep, then reload.";

const REASON: Record<SaveStopReason, string> = {
  access: "You don't have access to save this.",
  connection: "Check your connection.",
  fields: "Fix the marked fields and save again.",
  locked: "Someone else is editing this.",
  missing: "This is no longer here.",
  scope_mismatch: "This page belongs to another organization.",
  refused: "The server refused this save.",
  no_session: "Your session has ended.",
  no_selection: "Choose an organization first.",
  server: "The server is busy.",
  session: "Your session ended before your latest changes were saved.",
  stale: "Autosave stopped because a newer version was saved somewhere else.",
  too_large: "This is too large to save.",
  site_mismatch: "This page is for a website that isn't open now.",
};

const RECOVERY: Record<WebStudioRefusal, string> = {
  no_session: "Sign in again as the same person in another tab.",
  no_selection: "Choose the original organization and website in another tab.",
  scope_mismatch: "Switch back to the original organization in another tab.",
  site_mismatch:
    "Switch back to the original website in another tab, if it is still available.",
};

type SaveProblem = {
  action: "autosave" | "menu" | "save";
  reason: SaveStopReason | "paused";
  unconfirmed: boolean;
  atRisk: boolean;
  notice?: boolean;
  held?: boolean;
};

function saveAdvice({
  action,
  reason,
  unconfirmed,
  atRisk,
  notice,
  held = isSessionHeld(),
}: SaveProblem) {
  const prefix = unconfirmed ? "We couldn’t confirm the save. " : "";

  if (isWebStudioRefusal(reason)) {
    const copy = reason === "no_session" && !held && atRisk;

    if (notice) {
      if (!atRisk && !unconfirmed) {
        return WEB_STUDIO_REFUSAL_MESSAGES[reason];
      }

      const kept = atRisk ? "Your changes are still here. " : "";
      const loss = atRisk ? " Reloading will discard your changes." : "";

      const advice = copy
        ? `Copy your text first. ${RECOVERY[reason]}`
        : `${RECOVERY[reason]} Then save again here.`;

      return `${prefix}${kept}${advice}${loss}`;
    }

    if (reason !== "no_session") {
      const next =
        unconfirmed || !atRisk
          ? `${RECOVERY[reason]} Then save again here.`
          : KEEP_THEN_RELOAD;

      return `${prefix}${REASON[reason]} ${next}`;
    }

    const next = copy
      ? "Copy your text first, then sign in again."
      : "Sign in again, then save again.";

    return `${prefix}${REASON[reason]} ${next}`;
  }

  if (reason === "paused") {
    return unconfirmed
      ? "We couldn’t confirm your save. Autosave is paused. Keep this page open."
      : "Your latest changes are not saved. Autosave is paused. Keep this page open.";
  }

  if (reason === "fields") {
    return unconfirmed
      ? `${prefix}Fix the marked fields so we can check it.`
      : REASON.fields;
  }

  if (reason === "connection" || reason === "server") {
    if (action === "autosave") {
      return `${prefix}${REASON[reason]} We'll keep trying. Keep this page open.`;
    }

    const subject = action === "menu" ? " the menu" : "";

    return reason === "connection" && action === "menu"
      ? `${prefix}Check your connection and save the menu again.`
      : `${prefix}${REASON[reason]} Save${subject} again in a moment.`;
  }

  if (reason === "session") {
    return unconfirmed
      ? `${prefix}Your session ended. Save again to check it.`
      : `${REASON.session} Save again to keep them.`;
  }

  if (reason === "stale" && unconfirmed) {
    return LOST_ANSWER_MESSAGE;
  }

  const reload = atRisk ? KEEP_THEN_RELOAD : "Reload to continue.";

  const next = unconfirmed
    ? "Keep this page open and save again when you can."
    : reload;

  return `${prefix}${REASON[reason]} ${next}`;
}

export function describeSaveProblem(problem: SaveProblem) {
  const description = saveAdvice(problem);

  return {
    description,
    label: problem.unconfirmed ? "Save unconfirmed" : "Not saved",
    announcement: problem.unconfirmed
      ? description
      : `Your latest changes are not saved. ${description}`,
  };
}
