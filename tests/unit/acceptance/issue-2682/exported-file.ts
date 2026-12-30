const COLUMNS = ["label", "net_amount_cents", "gift_count"];

const cells = (line: string) => line.slice(1, -1).split('","');

export function readFile(file: string) {
  const [names = "", ...lines] = file.split("\r\n");
  const places = COLUMNS.map((name) => cells(names).indexOf(name));

  return lines.map((line) =>
    places.map((place) => cells(line)[place]).join(" "),
  );
}

export function withoutOldGifts(file: string, most: number) {
  const soFar = new Set(
    Array.from(
      { length: most },
      (_none, index) => `Old Giver ${(index + 1) * 2500} ${index + 1}`,
    ),
  );

  const place = readFile(file).findIndex((row) => soFar.has(row));

  return place === -1
    ? file
    : file
        .split("\r\n")
        .toSpliced(place + 1, 1)
        .join("\r\n");
}
