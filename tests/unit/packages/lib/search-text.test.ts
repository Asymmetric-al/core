import { foldForSearch } from "@asym/lib/search-text";
import { describe, expect, it } from "vitest";

const finds = (value: string, term: string) =>
  foldForSearch(value).includes(foldForSearch(term));

describe("foldForSearch", () => {
  it.each([
    ["José Quiñones", "quinones"],
    ["José Quiñones", "QUIÑONES"],
    ["Jose Quinones", "Quiñones"],
    ["Jose\u0301 Quin\u0303ones", "josé quinones"],
    ["Nguyễn Thị Hằng", "nguyen thi hang"],
    ["Łukasz Wójcik", "lukasz wojcik"],
    ["Søren Ødegård", "soren odegard"],
    ["Đặng Ánh", "dang anh"],
    ["İbrahim Işık", "ibrahim isik"],
    ["Иван Йовков", "ЙОВКОВ"],
    ["Νικος", "ΝΙΚΟΣ"],
    ["\u099C\u09DF \u09B0\u09BE\u09DF", "\u09B0\u09BE\u09AF\u09BC"],
    ["\u0938\u093E\u0921\u093C\u0940", "\u0938\u093E\u095C\u0940"],
    ["\u0418\u0306овков", "йовков"],
    ["\u1100\u1161\u11A8\u1112\u1161", "각하"],
  ])("finds %s by %s", (value, term) => {
    expect(finds(value, term)).toBe(true);
  });

  it.each([
    ["Иван Йовков", "Иовков"],
    ["Фёдор", "Федор"],
    ["Νίκη", "Νικη"],
    ["각", "가"],
    ["がく", "かく"],
    ["हिंदी", "हदी"],
    ["Strauß", "Straub"],
    ["Quinxones", "Quiñones"],
  ])("does not find %s by %s", (value, term) => {
    expect(finds(value, term)).toBe(false);
  });

  it("never folds a name away", () => {
    for (const name of ["김영희", "محمد", "山田", "\u0301", "ß"]) {
      expect(foldForSearch(name)).toBe(name);
    }
  });
});
