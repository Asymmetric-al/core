export type ReloadFollowUps = () => Promise<{ isSuccess: boolean }>;

export async function reloadThenFocus(
  reload: ReloadFollowUps,
  target: () => HTMLElement | null,
) {
  const pressed = document.activeElement;
  const { isSuccess } = await reload();
  const focused = document.activeElement;

  if (focused === document.body || (isSuccess && focused === pressed)) {
    target()?.focus();
  }
}
