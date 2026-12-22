/** src/providers/zahls: offene Zahlungen geben keine Bestellung. */
import { ZahlsNurBezahlt } from "../providers/zahls/service"

const status = async (gatewayStatus: string) => {
  jest.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          status: "success",
          data: [{ id: 7, status: gatewayStatus, amount: 375, currency: "CHF", referenceId: "payses_1" }],
        })
      )
  )
  const provider = new (ZahlsNurBezahlt as any)(
    { logger: console },
    { apiKey: "unit-test-key", instance: "unit-test", webhookSecret: "unit-test-secret" }
  )
  return (await provider.authorizePayment({ data: { id: "7" } })).status
}

afterEach(() => jest.restoreAllMocks())

describe("Zahlung beim Abschliessen der Bestellung", () => {
  // Mit «pending_authorization» legt Medusa eine unbezahlte Bestellung an.
  it("waiting → 'pending', nicht 'pending_authorization'", async () => {
    expect(await status("waiting")).toBe("pending")
  })

  it.each([
    ["confirmed", "captured"],
    ["authorized", "authorized"],
    ["cancelled", "canceled"],
    ["declined", "error"],
  ])("%s → '%s' wie im Plugin", async (zahls, medusa) => {
    expect(await status(zahls)).toBe(medusa)
  })

  it("behält die Kennung pp_zahls_zahls", () => {
    expect((ZahlsNurBezahlt as any).identifier).toBe("zahls")
  })
})
