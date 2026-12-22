/**
 * Interesse an ausverkauften Artikeln: Schema, Bestandsregel, Doppelsperre,
 * Mail-Darstellung und Route samt aller Grenzen.
 */

import { PostAusverkauftAnfrageSchema } from "../api/store/ausverkauft-anfrage/validators"
import {
  AUSVERKAUFT_ANFRAGE_LIMITS,
  createDuplikatSperre,
  istAusverkauft,
  renderAusverkauftAnfrage,
} from "../lib/ausverkauft-anfrage"

describe("PostAusverkauftAnfrageSchema", () => {
  it("nimmt eine Produkt-ID an und trimmt", () => {
    const r = PostAusverkauftAnfrageSchema.safeParse({ product_id: " prod_01HABC " })
    expect(r.success && r.data.product_id).toBe("prod_01HABC")
  })

  it("lehnt fremde ID-Formate ab", () => {
    for (const product_id of ["", "variant_1", "prod_", "prod_1;drop", "prod_" + "a".repeat(65), "../prod_1", undefined, 5]) {
      expect(PostAusverkauftAnfrageSchema.safeParse({ product_id }).success).toBe(false)
    }
  })
})

describe("istAusverkauft", () => {
  it("folgt der Regel der Storefront", () => {
    expect(istAusverkauft({ id: "v", manage_inventory: true }, 0)).toBe(true)
    expect(istAusverkauft({ id: "v", manage_inventory: true }, null)).toBe(true)
    expect(istAusverkauft({ id: "v", manage_inventory: true }, undefined)).toBe(true)
    expect(istAusverkauft({ id: "v", manage_inventory: true }, 3)).toBe(false)
    expect(istAusverkauft({ id: "v", manage_inventory: false }, 0)).toBe(false)
    expect(istAusverkauft({ id: "v", manage_inventory: true, allow_backorder: true }, 0)).toBe(false)
  })
})

describe("createDuplikatSperre", () => {
  it("merkt erst auf Zuruf und vergisst nach Ablauf", () => {
    const s = createDuplikatSperre({ windowMs: 1000 })
    expect(s.gesehen("k", 0)).toBe(false)
    expect(s.gesehen("k", 1)).toBe(false)
    s.merken("k", 10)
    expect(s.gesehen("k", 500)).toBe(true)
    expect(s.gesehen("k", 1010)).toBe(false)
  })

  it("wächst nicht über maxKeys, abgelaufene weichen", () => {
    const s = createDuplikatSperre({ windowMs: 1000, maxKeys: 2 })
    s.merken("a", 0)
    s.merken("b", 0)
    s.merken("c", 10)
    expect(s.gesehen("c", 20)).toBe(false)
    s.merken("c", 1001)
    expect(s.gesehen("c", 1002)).toBe(true)
  })
})

describe("renderAusverkauftAnfrage", () => {
  const zeit = new Date("2026-12-21T10:15:00Z")
  const env = { STORE_URL: "https://jibbit.ch/", MEDUSA_BACKEND_URL: "https://api.jibbit.ch" }

  it("nennt Artikel, Links und Zeit", () => {
    const m = renderAusverkauftAnfrage({ id: "prod_1", title: "OCB Papers", handle: "ocb-papers" }, zeit, env)
    expect(m.subject).toBe("Ausverkauft, aber gefragt: OCB Papers")
    for (const teil of [
      "Artikel: OCB Papers",
      "Im Admin: https://api.jibbit.ch/app/products/prod_1",
      "Im Shop: https://jibbit.ch/products/ocb-papers",
      "21.12.2026, 11:15 Uhr",
    ]) {
      expect(m.text).toContain(teil)
    }
    expect(m.html).toContain('href="https://api.jibbit.ch/app/products/prod_1"')
    expect(m.html).toContain('href="https://jibbit.ch/products/ocb-papers"')
  })

  it("escaped HTML und entfernt Steuerzeichen (auch im Betreff)", () => {
    const m = renderAusverkauftAnfrage(
      { id: "prod_1", title: '<img src=x onerror="alert(1)">\r\nBcc: x@y.ch', handle: "a&b" },
      zeit,
      env
    )
    expect(m.html).not.toMatch(/<img/)
    expect(m.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;")
    expect(m.subject).not.toMatch(/[\r\n]/)
    expect(m.text).not.toContain("\r")
    expect(m.text).toContain("https://jibbit.ch/products/a%26b")
  })
})

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

describe("POST /store/ausverkauft-anfrage", () => {
  function makeRes() {
    const res: any = {}
    res.status = jest.fn().mockReturnValue(res)
    res.json = jest.fn().mockReturnValue(res)
    res.end = jest.fn().mockReturnValue(res)
    res.setHeader = jest.fn().mockReturnValue(res)
    return res
  }

  interface Opts {
    sendOk?: boolean
    /** Verfügbare Menge je Variante (Vorgabe 0 = ausverkauft). */
    verfuegbar?: (variantId: string) => number
    status?: string
    kanal?: string
    zweiVarianten?: boolean
    manageInventory?: boolean
  }

  const varianteVon = (productId: string, n = "A") => `variant_${productId.slice(5)}${n}`

  function setup(opts: Opts = {}) {
    const logger = { info: jest.fn(), error: jest.fn(), warn: jest.fn() }
    const createNotifications =
      opts.sendOk === false ? jest.fn().mockRejectedValue(new Error("smtp")) : jest.fn().mockResolvedValue({})
    const graph = jest.fn(async ({ entity, filters }: any) => {
      if (entity === "product") {
        const id = filters.id as string
        if (id === "prod_UNBEKANNT") return { data: [] }
        const varianten = [varianteVon(id, "A"), ...(opts.zweiVarianten ? [varianteVon(id, "B")] : [])]
        return {
          data: [
            {
              id,
              title: `Papers ${id}`,
              handle: `papers-${id}`,
              status: opts.status ?? "published",
              sales_channels: [{ id: opts.kanal ?? "sc_1" }],
              variants: varianten.map((vid) => ({
                id: vid,
                manage_inventory: opts.manageInventory ?? true,
                allow_backorder: false,
              })),
            },
          ],
        }
      }
      if (entity === "product_variant_inventory_items") {
        return {
          data: (filters.variant_id as string[]).map((vid) => ({
            variant_id: vid,
            required_quantity: 1,
            variant: { manage_inventory: true, allow_backorder: false },
            inventory: { location_levels: [{ location_id: "sloc_1", available_quantity: opts.verfuegbar?.(vid) ?? 0 }] },
          })),
        }
      }
      if (entity === "sales_channel_locations") return { data: [{ stock_location_id: "sloc_1" }] }
      throw new Error(`unerwartet: ${entity}`)
    })
    const scope = {
      resolve: (key: string) => (key === "logger" ? logger : key === "query" ? { graph } : { createNotifications }),
    }
    const mkReq = (
      ip: string | null,
      body: Record<string, unknown> = {},
      extra: Record<string, unknown> = {}
    ) =>
      ({
        scope,
        headers: ip ? { "x-jibbit-client-ip": ip } : {},
        publishable_key_context: { sales_channel_ids: ["sc_1"] },
        validatedBody: { product_id: "prod_P1", ...body },
        ...extra,
      }) as any
    const call = async (req: any) => {
      const res = makeRes()
      await POST(req, res)
      return res
    }
    return { logger, createNotifications, graph, mkReq, call }
  }

  let POST: (req: any, res: any) => Promise<void>
  const envVorher = { ...process.env }
  beforeEach(() => {
    jest.isolateModules(() => {
      POST = require("../api/store/ausverkauft-anfrage/route").POST
    })
    process.env.ORDER_NOTIFICATION_TO = "shop@jibbit.ch, chef@jibbit.ch"
    process.env.STORE_URL = "https://jibbit.ch"
    process.env.MEDUSA_BACKEND_URL = "https://api.jibbit.ch"
  })
  afterAll(() => {
    process.env = envVorher
  })

  const logsVon = (logger: any) =>
    JSON.stringify([...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls])

  it("eine Mail pro Empfänger mit dem Titel aus der Datenbank, 204, keine Besucheradresse in Mail und Log", async () => {
    const { logger, createNotifications, mkReq, call } = setup()
    const res = await call(mkReq("1.2.3.4"))
    expect(res.status).toHaveBeenCalledWith(204)
    expect(createNotifications.mock.calls.map((c: any[]) => c[0].to).sort()).toEqual(["chef@jibbit.ch", "shop@jibbit.ch"])
    const n = createNotifications.mock.calls[0][0]
    expect(n.template).toBe("ausverkauft-anfrage")
    expect(n.resource_id).toBe("prod_P1")
    expect(n.content.subject).toBe("Ausverkauft, aber gefragt: Papers prod_P1")
    expect(JSON.stringify(n)).not.toContain("1.2.3.4")
    expect(logsVon(logger)).toContain("[ausverkauft-anfrage] gesendet")
    expect(logsVon(logger)).not.toContain("1.2.3.4")
  })

  it("unbekannter, unveröffentlichter oder fremder Artikel: 404", async () => {
    const a = setup()
    expect((await a.call(a.mkReq("1.2.3.4", { product_id: "prod_UNBEKANNT" }))).status).toHaveBeenCalledWith(404)
    const b = setup({ status: "draft" })
    expect((await b.call(b.mkReq("1.2.3.5"))).status).toHaveBeenCalledWith(404)
    const c = setup({ kanal: "sc_anderer" })
    expect((await c.call(c.mkReq("1.2.3.6"))).status).toHaveBeenCalledWith(404)
    for (const s of [a, b, c]) expect(s.createNotifications).not.toHaveBeenCalled()
  })

  it("vorrätiger Artikel: 409, keine Mail — auch wenn nur eine Variante Bestand hat", async () => {
    const voll = setup({ verfuegbar: () => 5 })
    expect((await voll.call(voll.mkReq("1.2.3.4"))).status).toHaveBeenCalledWith(409)
    const teilweise = setup({ zweiVarianten: true, verfuegbar: (vid) => (vid.endsWith("B") ? 2 : 0) })
    expect(
      (await teilweise.call(teilweise.mkReq("1.2.3.4"))).status
    ).toHaveBeenCalledWith(409)
    const ohneBestandsfuehrung = setup({ manageInventory: false })
    expect((await ohneBestandsfuehrung.call(ohneBestandsfuehrung.mkReq("1.2.3.4"))).status).toHaveBeenCalledWith(409)
    for (const s of [voll, teilweise, ohneBestandsfuehrung]) expect(s.createNotifications).not.toHaveBeenCalled()
  })

  it(`pro Adresse höchstens ${AUSVERKAUFT_ANFRAGE_LIMITS.proAdresse.max} pro Stunde, dann 429 mit Retry-After`, async () => {
    const { mkReq, call, graph } = setup()
    const max = AUSVERKAUFT_ANFRAGE_LIMITS.proAdresse.max
    for (let i = 0; i < max; i++) {
      const res = await call(mkReq("5.5.5.5", { product_id: `prod_X${i}` }))
      expect(res.status).toHaveBeenCalledWith(204)
    }
    const graphVorher = graph.mock.calls.length
    const res = await call(mkReq("5.5.5.5", { product_id: "prod_XX" }))
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.setHeader).toHaveBeenCalledWith("Retry-After", expect.any(String))
    // Abgelehnt, bevor die Datenbank gefragt wird.
    expect(graph.mock.calls.length).toBe(graphVorher)
    expect((await call(mkReq("6.6.6.6", { product_id: "prod_XX" }))).status).toHaveBeenCalledWith(204)
  })

  it("ohne erkennbare Adresse: 429 (fällt zu)", async () => {
    const { mkReq, call, createNotifications } = setup()
    expect((await call(mkReq(null))).status).toHaveBeenCalledWith(429)
    expect(createNotifications).not.toHaveBeenCalled()
  })

  it("dieselbe Anfrage binnen 24 h: 204 ohne zweite Mail", async () => {
    const { mkReq, call, createNotifications, logger } = setup()
    expect((await call(mkReq("7.7.7.7"))).status).toHaveBeenCalledWith(204)
    expect(createNotifications).toHaveBeenCalledTimes(2) // zwei Empfänger
    expect((await call(mkReq("7.7.7.7"))).status).toHaveBeenCalledWith(204)
    expect(createNotifications).toHaveBeenCalledTimes(2)
    expect(logsVon(logger)).toContain("doppelt, keine Mail")
    // Ein anderer Artikel und eine andere Person gehen durch.
    expect((await call(mkReq("7.7.7.7", { product_id: "prod_P2" }))).status).toHaveBeenCalledWith(204)
    expect((await call(mkReq("8.8.8.8"))).status).toHaveBeenCalledWith(204)
    expect(createNotifications).toHaveBeenCalledTimes(6)
  })

  it("ging die Mail nicht raus: 502, und ein zweiter Versuch ist nicht gesperrt", async () => {
    const kaputt = setup({ sendOk: false })
    const res = await kaputt.call(kaputt.mkReq("9.9.9.9"))
    expect(res.status).toHaveBeenCalledWith(502)
    // Gleiches Modul, Versand klappt wieder: dieselbe Anfrage wird zugestellt.
    const heil = setup()
    expect((await heil.call(heil.mkReq("9.9.9.9"))).status).toHaveBeenCalledWith(204)
    expect(heil.createNotifications).toHaveBeenCalled()
  })

  it(`für alle zusammen höchstens ${AUSVERKAUFT_ANFRAGE_LIMITS.insgesamt.max} pro Stunde`, async () => {
    const { mkReq, call, createNotifications, logger } = setup()
    const max = AUSVERKAUFT_ANFRAGE_LIMITS.insgesamt.max
    for (let i = 0; i < max; i++) {
      const res = await call(mkReq(`20.0.0.${i + 1}`, { product_id: `prod_G${i}` }))
      expect(res.status).toHaveBeenCalledWith(204)
    }
    const res = await call(mkReq("20.0.1.1", { product_id: "prod_GX" }))
    expect(res.status).toHaveBeenCalledWith(429)
    expect(createNotifications).toHaveBeenCalledTimes(max * 2)
    expect(logsVon(logger)).toContain("Obergrenze für alle erreicht")
  })
})
