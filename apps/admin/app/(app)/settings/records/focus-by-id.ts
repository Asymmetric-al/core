export const focusById = (id: string) =>
  document.querySelector<HTMLElement>(`#${CSS.escape(id)}`)?.focus();
