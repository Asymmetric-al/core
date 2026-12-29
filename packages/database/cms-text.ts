export function hasVisibleText(text: string) {
  return /(?![\p{Default_Ignorable_Code_Point}\u2800])[\p{L}\p{N}\p{S}\p{P}]/u.test(
    text,
  );
}
