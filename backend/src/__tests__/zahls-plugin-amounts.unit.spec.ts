/**
 * Medusa rechnet in Franken, zahls.ch in Rappen; ein Fehler um Faktor 100 wäre der Totalschaden.
 * Geprüft wird der kompilierte Plugin-Code aus node_modules, damit ein Update auffällt.
 */

import { dirname, join } from "node:path"

const pluginDir = dirname(require.resolve("@zahls/medusa-plugin/package.json"))

// Absoluter Pfad, weil die "exports"-Map des Pakets utils.js nicht freigibt.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const utils = require(
  join(pluginDir, ".medusa", "server", "src", "providers", "zahls", "utils.js")
) as {
  toMinorUnits: (amount: unknown, currencyCode: string) => number
  fromMinorUnits: (amount: number, currencyCode: string) => { numeric: number }
}

describe("zahls-Plugin: Dezimalbetrag → Rappen (toMinorUnits)", () => {
  it("CHF 3.75 wird zu 375 — nicht 374", () => {
    // 3.75 * 100 ist in IEEE-754 375.00000000000006.
    expect(utils.toMinorUnits(3.75, "chf")).toBe(375)
  })

  it("CHF 19.99 wird zu 1999 (Fliesskomma-Rest 1998.9999…)", () => {
    expect(utils.toMinorUnits(19.99, "chf")).toBe(1999)
  })

  it("Rappengenaue Beträge: 0.05 → 5, 0.01 → 1", () => {
    expect(utils.toMinorUnits(0.05, "chf")).toBe(5)
    expect(utils.toMinorUnits(0.01, "chf")).toBe(1)
  })

  it("ganze Franken: 27 → 2700, 100 → 10000", () => {
    expect(utils.toMinorUnits(27, "chf")).toBe(2700)
    expect(utils.toMinorUnits(100, "chf")).toBe(10000)
  })

  it("nimmt auch String-Beträge an (Medusa BigNumberInput)", () => {
    expect(utils.toMinorUnits("3.75", "chf")).toBe(375)
    expect(utils.toMinorUnits("19.99", "CHF")).toBe(1999)
  })

  it("nimmt rohe BigNumber-Objekte an ({ value, precision })", () => {
    // Medusa reicht Beträge in vier Gestalten durch; ein blankes Number(amount) ergäbe hier NaN.
    expect(utils.toMinorUnits({ value: "3.75", precision: 20 }, "chf")).toBe(375)
  })

  it("Gross-/Kleinschreibung der Währung ist egal", () => {
    expect(utils.toMinorUnits(3.75, "CHF")).toBe(375)
    expect(utils.toMinorUnits(3.75, "chf")).toBe(375)
  })

  it("liefert immer eine ganze Zahl", () => {
    for (const amount of [3.75, 19.99, 0.05, 42, 1234.56, 0.1 + 0.2]) {
      const rappen = utils.toMinorUnits(amount, "chf")
      expect(Number.isInteger(rappen)).toBe(true)
    }
  })
})

describe("zahls-Plugin: Rappen → Dezimalbetrag (fromMinorUnits)", () => {
  it("375 Rappen werden zu CHF 3.75", () => {
    expect(utils.fromMinorUnits(375, "chf").numeric).toBe(3.75)
  })

  it("1999 Rappen werden zu CHF 19.99", () => {
    expect(utils.fromMinorUnits(1999, "chf").numeric).toBe(19.99)
  })

  it("Rundreise Dezimal → Rappen → Dezimal ist verlustfrei", () => {
    for (const amount of [3.75, 19.99, 0.05, 27, 100, 1234.56]) {
      const rappen = utils.toMinorUnits(amount, "chf")
      expect(utils.fromMinorUnits(rappen, "chf").numeric).toBe(amount)
    }
  })
})
