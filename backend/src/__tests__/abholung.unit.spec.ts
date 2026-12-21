/**
 * «Wurde abgeholt» und die Sperre «Als versendet markieren» bei Abholung
 * (src/lib/abholung.ts, src/lib/abholung-schutz.ts, Routen unter
 * src/api/admin/orders/[id]/abholung).
 *
 * Medusas `markOrderFulfillmentAsDeliveredWorkflow` ist gemockt: Geprüft wird,
 * dass er für die richtigen Fälle mit der richtigen Eingabe läuft — nicht der
 * Workflow selbst (der braucht eine echte Datenbank). Alle Daten sind erfunden.
 */

jest.mock("@medusajs/medusa/core-flows", () => ({
  markOrderFulfillmentAsDeliveredWorkflow: jest.fn(),
}))

import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { markOrderFulfillmentAsDeliveredWorkflow } from "@medusajs/medusa/core-flows"

import { POST } from "../api/admin/orders/[id]/abholung/[fulfillment_id]/abgeholt/route"
import { GET } from "../api/admin/orders/[id]/abholung/route"
import middlewares from "../api/middlewares"
import {
  type AbholLage,
  abholZustand,
  aktiveLieferungen,
  entscheideAbgeholt,
  MELDUNG_VERSENDET_GESPERRT,
  offeneAbholungen,
} from "../lib/abholung"
import { sperreVersendetBeiAbholung } from "../lib/abholung-schutz"

const workflowMock = markOrderFulfillmentAsDeliveredWorkflow as unknown as jest.Mock

const ful = (id: string, o: Record<string, unknown> = {}) => ({
  id,
  created_at: "2026-12-20T09:00:00Z",
  canceled_at: null,
  shipped_at: null,
  delivered_at: null,
  ...o,
})

const abholBestellung = (o: Record<string, unknown> = {}) => ({
  id: "order_1",
  status: "pending",
  canceled_at: null,
  metadata: { pickup: true },
  shipping_methods: [{ shipping_option_id: "so_abholung", data: { pickup: true } }],
  fulfillments: [ful("ful_1")],
  ...o,
})

const versandBestellung = (o: Record<string, unknown> = {}) =>
  abholBestellung({
    metadata: {},
    shipping_methods: [{ shipping_option_id: "so_post", data: {} }],
    ...o,
  })

/** Fake-Container: `graph` antwortet je nach Entität. */
function scope(
  bestellungen: unknown[],
  optionen: unknown[] = [],
  graphFehler?: Error
) {
  const graph = jest.fn(async ({ entity }: { entity: string }) => {
    if (graphFehler) throw graphFehler
    return { data: entity === "order" ? bestellungen : optionen }
  })
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return {
    graph,
    logger,
    resolve: (key: string) => {
      if (key === ContainerRegistrationKeys.QUERY) return { graph }
      if (key === ContainerRegistrationKeys.LOGGER) return logger
      throw new Error(`unerwartet: ${key}`)
    },
  }
}

function antwort() {
  const json = jest.fn()
  const status = jest.fn().mockReturnValue({ json })
  return { json, status }
}

describe("abholZustand / offene Fulfillments", () => {
  it("storniert geht vor geliefert, versendet ist noch offen", () => {
    expect(abholZustand(ful("a"))).toBe("offen")
    expect(abholZustand(ful("a", { shipped_at: "2026-12-20" }))).toBe("offen")
    expect(abholZustand(ful("a", { delivered_at: "2026-12-21" }))).toBe("abgeholt")
    expect(
      abholZustand(ful("a", { delivered_at: "2026-12-21", canceled_at: "2026-12-21" }))
    ).toBe("storniert")
  })

  it("offen = nicht storniert und nicht abgeholt", () => {
    const liste = [
      ful("offen"),
      ful("versendet", { shipped_at: "2026-12-20" }),
      ful("abgeholt", { delivered_at: "2026-12-21" }),
      ful("storniert", { canceled_at: "2026-12-21" }),
    ]
    expect(offeneAbholungen(liste).map((l) => l.id)).toEqual(["offen", "versendet"])
    expect(aktiveLieferungen(liste).map((l) => l.id)).toEqual(["offen", "versendet", "abgeholt"])
    expect(offeneAbholungen(null)).toEqual([])
    expect(aktiveLieferungen(undefined)).toEqual([])
  })
})

describe("entscheideAbgeholt", () => {
  const lage = (o: Partial<AbholLage> = {}): AbholLage => ({
    order_id: "order_1",
    abholung: true,
    status: "pending",
    canceled_at: null,
    lieferungen: [ful("ful_1")],
    ...o,
  })

  it("erlaubt ein offenes Fulfillment einer Abholbestellung", () => {
    expect(entscheideAbgeholt(lage(), "ful_1")).toMatchObject({ ok: true, lieferung: { id: "ful_1" } })
  })
  it("verweigert Versandbestellungen", () => {
    const e = entscheideAbgeholt(lage({ abholung: false }), "ful_1")
    expect(e).toMatchObject({ ok: false, art: "not_allowed" })
    if (!e.ok) expect(e.fehler).toMatch(/versendet, nicht abgeholt/)
  })
  it("verweigert stornierte Bestellungen", () => {
    expect(entscheideAbgeholt(lage({ status: "canceled" }), "ful_1")).toMatchObject({ ok: false })
    expect(entscheideAbgeholt(lage({ canceled_at: "2026-12-21" }), "ful_1")).toMatchObject({ ok: false })
  })
  it("fremdes Fulfillment: not_found", () => {
    expect(entscheideAbgeholt(lage(), "ful_fremd")).toMatchObject({ ok: false, art: "not_found" })
  })
  it("storniertes oder schon abgeholtes Fulfillment: not_allowed", () => {
    const storniert = entscheideAbgeholt(lage({ lieferungen: [ful("ful_1", { canceled_at: "x" })] }), "ful_1")
    expect(storniert).toMatchObject({ ok: false, art: "not_allowed" })
    if (!storniert.ok) expect(storniert.fehler).toMatch(/storniert/)
    const abgeholt = entscheideAbgeholt(lage({ lieferungen: [ful("ful_1", { delivered_at: "x" })] }), "ful_1")
    expect(abgeholt).toMatchObject({ ok: false, art: "not_allowed" })
    if (!abgeholt.ok) expect(abgeholt.fehler).toMatch(/schon als abgeholt/)
  })
})

describe("POST /admin/orders/:id/abholung/:fulfillment_id/abgeholt", () => {
  let run: jest.Mock
  beforeEach(() => {
    run = jest.fn().mockResolvedValue({ result: undefined })
    workflowMock.mockReset()
    workflowMock.mockReturnValue({ run })
  })

  const req = (s: ReturnType<typeof scope>, fulfillmentId = "ful_1") =>
    ({
      params: { id: "order_1", fulfillment_id: fulfillmentId },
      scope: s,
      auth_context: { actor_type: "user", actor_id: "user_1" },
    }) as any

  it("Abholbestellung: Medusas Workflow mit Bestellung, Fulfillment und ohne Benachrichtigung", async () => {
    const s = scope([abholBestellung()])
    const res = antwort()
    await POST(req(s), res as any)
    expect(workflowMock).toHaveBeenCalledWith(s)
    expect(run).toHaveBeenCalledWith({
      input: { orderId: "order_1", fulfillmentId: "ful_1", no_notification: true },
    })
    expect(res.json).toHaveBeenCalledWith({ order_id: "order_1", fulfillment_id: "ful_1", abgeholt: true })
    expect(s.logger.info).toHaveBeenCalledWith(expect.stringContaining("abgeholt"))
  })

  it("erkennt die Abholung auch nur an der Shipping Option (resolvePickup, Marker 3)", async () => {
    const s = scope(
      [versandBestellung({ shipping_methods: [{ shipping_option_id: "so_abholung", data: {} }] })],
      [{ id: "so_abholung", type: { code: "pickup" } }]
    )
    await POST(req(s), antwort() as any)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("verweigert Versandbestellungen, Workflow läuft nicht", async () => {
    const s = scope([versandBestellung()], [{ id: "so_post", type: { code: "standard" } }])
    await expect(POST(req(s), antwort() as any)).rejects.toMatchObject({
      type: MedusaError.Types.NOT_ALLOWED,
    })
    expect(run).not.toHaveBeenCalled()
  })

  it("verweigert ein fremdes Fulfillment", async () => {
    const s = scope([abholBestellung()])
    await expect(POST(req(s, "ful_fremd"), antwort() as any)).rejects.toMatchObject({
      type: MedusaError.Types.NOT_FOUND,
    })
    expect(run).not.toHaveBeenCalled()
  })

  it("verweigert stornierte und schon abgeholte Fulfillments", async () => {
    for (const f of [ful("ful_1", { canceled_at: "2026-12-21" }), ful("ful_1", { delivered_at: "2026-12-21" })]) {
      const s = scope([abholBestellung({ fulfillments: [f] })])
      await expect(POST(req(s), antwort() as any)).rejects.toMatchObject({
        type: MedusaError.Types.NOT_ALLOWED,
      })
    }
    expect(run).not.toHaveBeenCalled()
  })

  it("unbekannte Bestellung: 404", async () => {
    await expect(POST(req(scope([])), antwort() as any)).rejects.toMatchObject({
      type: MedusaError.Types.NOT_FOUND,
    })
    expect(run).not.toHaveBeenCalled()
  })
})

describe("GET /admin/orders/:id/abholung", () => {
  it("meldet Abholung und offene Fulfillments", async () => {
    const s = scope([
      abholBestellung({
        fulfillments: [ful("ful_1"), ful("ful_2", { delivered_at: "x" }), ful("ful_3", { canceled_at: "x" })],
      }),
    ])
    const res = antwort()
    await GET({ params: { id: "order_1" }, scope: s } as any, res as any)
    expect(res.json).toHaveBeenCalledWith({ order_id: "order_1", abholung: true, offen: ["ful_1"] })
  })

  it("Versandbestellung: abholung false", async () => {
    const s = scope([versandBestellung()], [{ id: "so_post" }])
    const res = antwort()
    await GET({ params: { id: "order_1" }, scope: s } as any, res as any)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ abholung: false }))
  })
})

describe("Sperre «Als versendet markieren» bei Abholung", () => {
  const req = (s: ReturnType<typeof scope>) => ({ params: { id: "order_1", fulfillment_id: "ful_1" }, scope: s }) as any

  it("Abholbestellung: 403 mit deutscher Meldung, next nicht aufgerufen", async () => {
    const res = antwort()
    const next = jest.fn()
    await sperreVersendetBeiAbholung(req(scope([abholBestellung()])), res as any, next)
    expect(res.status).toHaveBeenCalledWith(403)
    expect(res.json).toHaveBeenCalledWith({ type: "not_allowed", message: MELDUNG_VERSENDET_GESPERRT })
    expect(MELDUNG_VERSENDET_GESPERRT).toBe("Abholbestellung: bitte «Wurde abgeholt» benutzen.")
    expect(next).not.toHaveBeenCalled()
  })

  it("Versandbestellung: läuft durch", async () => {
    const res = antwort()
    const next = jest.fn()
    await sperreVersendetBeiAbholung(
      req(scope([versandBestellung()], [{ id: "so_post" }])),
      res as any,
      next
    )
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
  })

  it("Datenbankfehler: läuft durch (fail open) und warnt im Log", async () => {
    const s = scope([], [], new Error("db weg"))
    const res = antwort()
    const next = jest.fn()
    await sperreVersendetBeiAbholung(req(s), res as any, next)
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
    expect(s.logger.warn).toHaveBeenCalledWith(expect.stringContaining("db weg"))
  })

  it("unbekannte Bestellung: läuft durch (Medusa antwortet 404)", async () => {
    const res = antwort()
    const next = jest.fn()
    await sperreVersendetBeiAbholung(req(scope([])), res as any, next)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it("hängt an der Route shipments (nur POST)", () => {
    const route = (middlewares as any).routes.find((r: any) => String(r.matcher).endsWith("/shipments"))
    expect(route.matcher).toBe("/admin/orders/:id/fulfillments/:fulfillment_id/shipments")
    expect([route.method, route.methods].flat()).toContain("POST")
    expect(route.middlewares).toContain(sperreVersendetBeiAbholung)
  })
})
