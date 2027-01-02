export const SUSPENDED_IMPORT =
  "This import stopped because your ministry's access was suspended.";

export const SIGNED_OUT = {
  happened: "You're signed out.",
  nextStep: "Sign in again.",
} as const;

export const HELD_ROW_REFUSALS = {
  held_row_has_closed_column: {
    reason: "This row uses a field you can't edit.",
    nextStep: "Ask someone who can edit it to review this row.",
  },
  held_row_cannot_be_used: {
    reason: "We couldn't use this row.",
    nextStep: "Compare the row with the person before trying again.",
  },
} as const;

export const DATA_TOOLS_WORDS = {
  name: "Data Tools",
  loading: "Loading Data Tools…",
  sections: "Data Tools sections",
  imports: "Imports",
  switch: "Switch",
  rememberedMappings: "Remembered mappings",
  noAccess: "You don't have access to Data Tools.",
  noAccessNextStep:
    "Send a request to the people who manage access for your ministry.",
  requestAccess: "Request access",
  manageRequest: "Request Data Tools Manage access",
  accessRequest: "Request access to Data Tools",
  requesting: "Sending your request…",
  requested: "Your request was sent.",
  requestNotSent: "We couldn't send your request. Try again in a few minutes.",
  pageLoadFailed: "This page couldn't load. Your import is safe.",
  tryAgain: "Try again",
  openImports: "Go to the Imports list",
  hideValues: "Hide values",
  valuesHidden:
    "Values are hidden on every Data Tools page until you turn this off or sign out.",
  valuesShown: "Values are shown.",
  hideValuesNotSaved: "We couldn't change this. Try again.",
  switchEmpty: "Your ministry's Switch will be prepared here.",
  rememberedMappingsEmpty:
    "Column and value choices your ministry has made before will be kept here.",
} as const;

export const MAPPING_WORDS = {
  mustMatch: "Enter the name shown above to delete the mapping.",
  needed: "Enter a mapping name.",
  tooLong: "Use 120 characters or fewer.",
  removeHelp:
    "Future files won’t use these matches. Drafts and finished imports keep their choices.",
  renameHelp:
    "Only the mapping name changes. Drafts and finished imports keep their choices.",
  confirmName: "Enter the mapping name",
  newName: "Mapping name",
  removeAction: "Delete mapping",
  save: "Save name",
  cancel: "Cancel",
  source: "Source",
  mapping: "Mapping",
  by: "Last used by",
  when: "Last used",
  actions: "Actions",
  hidden: "Hidden",
  hiddenMapping: "Hidden mapping",
  rename: "Rename",
  remove: "Delete",
  renamed: "Mapping renamed.",
  removed: "Mapping removed.",
  help: "Mappings are grouped by source. Each one remembers your choices for files with the same columns.",
  none: "No mappings match your search.",
  empty: "No remembered mappings yet.",
  find: "Find a mapping",
  search: "Search",
  clear: "Clear search",
  loading: "Loading remembered mappings",
  placeholder: "Mapping name or source",
  loadError: "We couldn't load your remembered mappings.",
  saveError: "We couldn't save this change.",
  unknown:
    "We couldn't tell if your change was saved. Try the same change again.",
} as const;
