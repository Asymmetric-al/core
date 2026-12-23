const NOT_TYPED_WORK = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "password",
  "radio",
  "range",
  "reset",
  "search",
  "submit",
]);

const SECRET =
  /(?:^|\s)(?:current-password|new-password|one-time-code)(?:\s|$)/;

const SEARCH_ROLES = new Set(["combobox", "searchbox"]);
const EDITABLE = '[contenteditable]:not([contenteditable="false" i])';

const typedFields = new Set<HTMLElement>();
const sources = new Set<() => boolean>();

function holdsTypedText(field: HTMLElement): boolean {
  const text =
    field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
      ? field.value
      : field.textContent;

  return field.isConnected && text.trim() !== "";
}

function forgetEmptyFields(): void {
  for (const field of typedFields) {
    if (!holdsTypedText(field)) {
      typedFields.delete(field);
    }
  }
}

function typedFieldOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) {
    return null;
  }

  if (
    SEARCH_ROLES.has(target.getAttribute("role") ?? "") ||
    SECRET.test(target.getAttribute("autocomplete") ?? "")
  ) {
    return null;
  }

  if (target instanceof HTMLInputElement) {
    return NOT_TYPED_WORK.has(target.type) ? null : target;
  }

  return target instanceof HTMLTextAreaElement
    ? target
    : target.closest<HTMLElement>(EDITABLE);
}

function recordField(target: EventTarget | null): void {
  const field = typedFieldOf(target);

  if (field) {
    forgetEmptyFields();
    typedFields.add(field);
  }
}

function recordTyping(event: Event): void {
  if (event.isTrusted) {
    recordField(event.target);
  }
}

function recordEarlierTyping(): void {
  const fields = document.querySelectorAll<
    HTMLInputElement | HTMLTextAreaElement
  >("input, textarea");

  for (const field of fields) {
    if (field.value !== field.defaultValue) {
      recordField(field);
    }
  }
}

export function watchTyping(): () => void {
  document.addEventListener("input", recordTyping, true);
  recordEarlierTyping();

  return () => {
    document.removeEventListener("input", recordTyping, true);
    typedFields.clear();
  };
}

export function registerUnsavedWork(hasWork: () => boolean): () => void {
  sources.add(hasWork);

  return () => {
    sources.delete(hasWork);
  };
}

export function hasUnsavedWork(): boolean {
  forgetEmptyFields();

  return typedFields.size > 0 || [...sources].some((hasWork) => hasWork());
}
