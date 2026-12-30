const key = "web-studio:open-created";

let expected: string | null = null;

export function rememberEditorFocus(id: string | number | null) {
  expected = id === null ? null : String(id);

  try {
    if (expected) {
      window.sessionStorage.setItem(key, expected);
    } else {
      window.sessionStorage.removeItem(key);
    }

    return true;
  } catch {
    return false;
  }
}

export function isOpening(id: string | number | null | undefined) {
  try {
    return (expected ?? window.sessionStorage.getItem(key)) === String(id);
  } catch {
    return expected === String(id);
  }
}
