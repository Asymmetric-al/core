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
  held: "You can only read this right now. The notice above the form says why.",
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

export type SaveProblem = {
  action: "autosave" | "menu" | "save" | "try" | "restore";
  created?: boolean;
  reason: SaveStopReason | "paused" | "correcting";
  unconfirmed: boolean;
  atRisk: boolean;
  notice?: boolean;
  held?: boolean;
};

function outcomeOf({ created, unconfirmed, notice, action }: SaveProblem) {
  if (created) {
    return unconfirmed
      ? "This was created. We couldn't confirm your latest changes."
      : "This was created. Your latest changes are not saved.";
  }

  if (action === "try") {
    if (!unconfirmed) {
      return "This was not created.";
    }

    return notice
      ? "We couldn’t confirm that this was created."
      : "We couldn't confirm that this was created.";
  }

  return unconfirmed ? "We couldn’t confirm the save." : "";
}

function gateAdvice(problem: SaveProblem, reason: WebStudioRefusal) {
  const {
    action,
    unconfirmed,
    created,
    atRisk,
    notice,
    held = isSessionHeld(),
  } = problem;

  const retry = action === "try";
  const first = retry && !created && unconfirmed;
  const copy = reason === "no_session" && !held && atRisk;

  if (notice && !retry && !created && !atRisk && !unconfirmed) {
    return WEB_STUDIO_REFUSAL_MESSAGES[reason];
  }

  const words = [outcomeOf(problem)];

  if (notice && retry) {
    words.push("Keep this form open.");
  } else if (notice && atRisk) {
    words.push("Your changes are still here.");
  } else if (!notice && (!retry || reason === "no_session")) {
    words.push(REASON[reason]);
  }

  if (copy) {
    words.push(
      notice
        ? `Copy your text first. ${RECOVERY.no_session}`
        : "Copy your text first, then sign in again.",
    );

    if (first) {
      words.push(
        "It may already have been created. Check the list before you create it again.",
      );
    }
  } else {
    words.push(
      RECOVERY[reason],
      retry ? "Then try again here." : "Then save again here.",
    );

    if (first) {
      words.push("You won't get a second one.");
    }
  }

  if (notice && !retry && atRisk) {
    words.push("Reloading will discard your changes.");
  }

  return words.filter(Boolean).join(" ");
}

const RESTORE_REASON: Partial<Record<SaveStopReason, string>> = {
  access: "You don't have access to this version.",
  connection: "",
  held: "Somebody else is editing this.",
  missing: "This version is no longer available to you.",
  server: REASON.server,
  too_large: "This request is too large.",
};

function restoreAdvice(reason: SaveStopReason, unconfirmed: boolean) {
  if (isWebStudioRefusal(reason)) {
    const prefix = unconfirmed ? "We couldn’t confirm the restore. " : "";

    return `${prefix}${RECOVERY[reason]} Then choose Restore as a new draft again.`;
  }

  const why = RESTORE_REASON[reason];

  if (unconfirmed) {
    return [
      "We couldn’t confirm the restore.",
      why ?? "The server refused the check.",
      "Choose Restore as a new draft again to check it.",
    ]
      .filter(Boolean)
      .join(" ");
  }

  return `${why ?? "This version was not restored."} Choose Restore as a new draft again.`;
}

export function saveAdvice(problem: SaveProblem) {
  const { action, reason, unconfirmed, created, atRisk } = problem;

  if (reason === "correcting") {
    return "This was created. Saving your latest changes.";
  }

  if (action === "restore") {
    return restoreAdvice(reason === "paused" ? "server" : reason, unconfirmed);
  }

  if (isWebStudioRefusal(reason)) {
    return gateAdvice(problem, reason);
  }

  const outcome = outcomeOf(problem);
  const prefix = outcome ? `${outcome} ` : "";

  if (action === "try") {
    const once = !created && unconfirmed ? " You won't get a second one." : "";

    if (reason === "connection") {
      return `${prefix}Check your connection, then try again.${once}`;
    }

    const why =
      reason === "refused"
        ? "The server refused the check."
        : REASON[reason === "paused" ? "server" : reason];

    return `${prefix}${why} Keep this form open and try again here.${once}`;
  }

  if (reason === "paused") {
    return unconfirmed
      ? "We couldn’t confirm your save. Autosave is paused. Keep this page open."
      : "Your latest changes are not saved. Autosave is paused. Keep this page open.";
  }

  if (created) {
    return reason === "stale"
      ? `${prefix}It was changed somewhere else since then. Copy anything you want to keep, then open it from the list.`
      : `${prefix}${REASON[reason]}`;
  }

  if (reason === "held") {
    return `${prefix}${REASON.held}`;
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

  if (problem.reason === "correcting") {
    return { description, label: "Saving", announcement: description };
  }

  return {
    description,
    label: problem.unconfirmed ? "Save unconfirmed" : "Not saved",
    announcement:
      problem.unconfirmed || problem.created || problem.reason === "paused"
        ? description
        : `Your latest changes are not saved. ${description}`,
  };
}
