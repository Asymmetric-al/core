import type { Data, FieldState, FormState } from "payload";

type ReadFields = () => FormState;

const openForms = new Map<string, ReadFields>();

const savedForms = new Map<
  string,
  { readonly fields: FormState; readonly savedAt: string }
>();

export function openForm(key: string, read: ReadFields): () => void {
  openForms.set(key, read);

  return () => {
    if (openForms.get(key) === read) {
      openForms.delete(key);
      savedForms.delete(key);
    }
  };
}

export const readForm = (key: string): FormState | null =>
  openForms.get(key)?.() ?? null;

export function keepSavedForm(
  key: string,
  savedAt: string,
  fields: FormState | null,
): void {
  if (fields) {
    savedForms.set(key, { fields, savedAt });
  }
}

export function readSavedForm(key: string, { updatedAt }: Data): FormState {
  const saved = savedForms.get(key);

  return saved && saved.savedAt === updatedAt ? saved.fields : {};
}

const holdsSameValue = (
  before: FieldState | undefined,
  after: FieldState | undefined,
): boolean =>
  before?.value === after?.value ||
  JSON.stringify(before?.value) === JSON.stringify(after?.value);

const rowIds = (field: FieldState | undefined): string =>
  JSON.stringify(field?.rows?.map(({ id }) => id) ?? []);

export function withoutOlderText(
  answer: FormState,
  sent: FormState,
  current: FormState,
): FormState {
  const changedLists = Object.keys({ ...sent, ...current }).filter(
    (path) => rowIds(sent[path]) !== rowIds(current[path]),
  );

  const isInChangedList = (path: string) =>
    changedLists.some((list) => path === list || path.startsWith(`${list}.`));

  return Object.fromEntries(
    Object.entries(answer)
      .filter(([path]) => !isInChangedList(path))
      .map(([path, field]) => {
        if (holdsSameValue(sent[path], current[path])) {
          return [path, field];
        }

        const { initialValue: _initialValue, value: _value, ...rest } = field;

        return [path, rest];
      }),
  );
}
