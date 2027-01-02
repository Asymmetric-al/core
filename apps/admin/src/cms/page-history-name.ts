export function historyNameInSentence(name: string) {
  if (
    name === "You" ||
    name === "A colleague" ||
    name === "A former colleague"
  ) {
    return name.toLowerCase();
  }

  return name;
}
