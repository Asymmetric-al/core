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

const rowIds = (field: FieldState | undefined): string =>
  JSON.stringify(field?.rows?.map(({ id }) => id) ?? []);

export function changedLists(sent: FormState, current: FormState) {
  return Object.keys({ ...sent, ...current }).filter(
    (path) => rowIds(sent[path]) !== rowIds(current[path]),
  );
}

const inList = (path: string, lists: string[]) =>
  lists.some((list) => path === list || path.startsWith(`${list}.`));

export const fieldsInLists = (fields: FormState, lists: string[]): FormState =>
  Object.fromEntries(
    Object.entries(fields).filter(([path]) => inList(path, lists)),
  );

export function withoutOlderText(
  answer: FormState,
  sent: FormState,
  current: FormState,
  lists = changedLists(sent, current),
): FormState {
  return Object.fromEntries(
    Object.entries(answer)
      .filter(([path]) => !inList(path, lists))
      .map(([path, field]) => {
        if (sent[path]?.value === current[path]?.value) {
          return [path, field];
        }

        const { initialValue: _initialValue, value: _value, ...rest } = field;

        return [path, rest];
      }),
  );
}
