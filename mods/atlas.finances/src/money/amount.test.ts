// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  AMOUNT_MOST,
  amountText,
  currencies,
  currencyText,
  homeCurrency,
  moneyText,
  readAmount,
} from "./amount";
import { AMERICAN, BRITISH, setRegionLocale } from "../../../../src/kit/lib/region";

describe("an amount somebody types", () => {
  it("may have a point or a comma for its decimals, and either for its thousands", () => {
    const pence: Record<string, number> = {
      "9.99": 999,
      "9,99": 999,
      "9.9": 990,
      "9": 900,
      "9.": 900,
      "1,234.50": 123450,
      "1.234,50": 123450,
      "1 234,50": 123450,
      "1'234.50": 123450,
      "1,234": 123400,
      "1,234,567": 123456700,
      "0": 0,
    };
    for (const [text, amount] of Object.entries(pence)) {
      expect(readAmount(text, "GBP"), text).toBe(amount);
    }
  });

  it("follows the currency's own number of decimals", () => {
    expect(readAmount("1,200", "JPY")).toBe(1200);
    expect(readAmount("1.234", "KWD")).toBe(1234);
    expect(readAmount("12.5", "JPY")).toBeNull();
  });

  it("is refused when it is not one", () => {
    for (const bad of [
      "",
      "free",
      "-5",
      "9.999.9",
      "1,23,4",
      "1.2.3",
      "9 pounds",
      "9".repeat(21),
    ]) {
      expect(readAmount(bad, "GBP"), bad).toBeNull();
    }
    expect(readAmount(String(AMOUNT_MOST), "GBP")).toBeNull();
  });

  it("comes back from the text a field starts with", () => {
    for (const currency of ["GBP", "JPY", "KWD"]) {
      expect(readAmount(amountText(1005, currency), currency), currency).toBe(1005);
    }
  });
});

it("money is written with its currency", () => {
  expect(moneyText(1099, "GBP")).toContain("10.99");
  expect(moneyText(1099, "JPY")).toContain("1,099");
});

it("money is written the way of the region in use, and again when that changes", () => {
  setRegionLocale(BRITISH);
  expect(moneyText(123456, "USD")).toBe("US$1,234.56");
  expect(moneyText(123456, "GBP")).toBe("£1,234.56");
  setRegionLocale(AMERICAN);
  expect(moneyText(123456, "USD")).toBe("$1,234.56");
  setRegionLocale(null);
});

describe("the currencies", () => {
  it("offers each once, the kept one too, even one the computer doesn't know", () => {
    const { common, others } = currencies("ZZZ");
    expect(others).toContain("ZZZ");
    expect(new Set([...common, ...others]).size).toBe(common.length + others.length);
    expect(currencyText("ZZZ")).toBe("ZZZ");
    expect(currencyText("GBP")).toMatch(/^GBP, ./);
  });

  it("starts with the one of the computer's region", () => {
    expect(homeCurrency(["en-GB", "en-US"])).toBe("GBP");
    expect(homeCurrency(["en", "hi-IN"])).toBe("INR");
    expect(homeCurrency(["not a tag", "fr-FR"])).toBe("EUR");
  });
});
