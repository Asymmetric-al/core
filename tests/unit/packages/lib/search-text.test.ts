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
    ["علی\u200Cرضا رضایی", "علیرضا"],
    ["علیرضا رضایی", "علی\u200Cرضا"],
    ["ශ්\u200Dරී සිල්වා", "ශ්රී"],
    ["ශ්රී සිල්වා", "ශ්\u200Dරී"],
    ["Ana\u200CReyes", "anareyes"],
    ["AnaReyes", "ana\u200Creyes"],
    ["\u0627\u200D\u0654", "\u0627\u200D\u0654"],
    ["\u0438\u200C\u0306", "\u0438\u200C\u0306"],
    ["\u1100\u200C\u1161", "\u1100\u200C\u1161"],
    ["e\u200C\u0301", "e"],
    ["é", "e\u200C\u0301"],
  ])("finds %s by %s", (value, term) => {
    expect(finds(value, term)).toBe(true);
  });

  it("composes NFC before stripping joiners so split sequences stay distinct from composed letters", () => {
    expect(foldForSearch("\u0627\u200D\u0654")).toBe("\u0627\u0654");
    expect(foldForSearch("\u0627\u200D\u0654")).not.toBe(
      foldForSearch("\u0623"),
    );
    expect(foldForSearch("\u0438\u200C\u0306")).toBe("\u0438\u0306");
    expect(foldForSearch("\u0438\u200C\u0306")).not.toBe(
      foldForSearch("\u0439"),
    );
    expect(foldForSearch("\u1100\u200C\u1161")).toBe("\u1100\u1161");
    expect(foldForSearch("\u1100\u200C\u1161")).not.toBe(
      foldForSearch("\uAC00"),
    );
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
