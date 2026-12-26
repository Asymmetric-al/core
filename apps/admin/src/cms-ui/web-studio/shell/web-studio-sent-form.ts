import type { Data, FieldState, FormState } from "payload";

type ReadFields = (() => FormState) | undefined;

export type FormOwner = {
  readonly key: string;
  saved?: { readonly fields: FormState; readonly savedAt: string };
};

type SentForm = {
  readonly fields: FormState;
  readonly owner: FormOwner;
};

type OpenForm = {
  readonly owner: FormOwner;
  readonly read: ReadFields;
};

const openForms = new Map<string, OpenForm>();

export function openForm(
  key: string,
  read: ReadFields,
  owner?: FormOwner,
): () => void {
  const form: OpenForm = { owner: owner ?? { key }, read };
  openForms.set(key, form);

  return () => {
    if (openForms.get(key) === form) {
      openForms.delete(key);
    }
  };
}

export const readForm = (key: string): FormState | null =>
  openForms.get(key)?.read?.() ?? null;

export function captureForm(key: string): SentForm | null {
  const form = openForms.get(key);

  return form?.read ? { fields: form.read(), owner: form.owner } : null;
}

export function keepSavedForm(
  key: string,
  savedAt: string,
  sent: SentForm | null,
): void {
  if (sent?.owner.key === key) {
    sent.owner.saved = { fields: sent.fields, savedAt };
  }
}

export function readSavedForm(key: string, { updatedAt }: Data): FormState {
  const saved = openForms.get(key)?.owner.saved;

  return saved && saved.savedAt === updatedAt ? saved.fields : {};
}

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
        if (sent[path]?.value === current[path]?.value) {
          return [path, field];
        }

        const { initialValue: _initialValue, value: _value, ...rest } = field;

        return [path, rest];
      }),
  );
}
