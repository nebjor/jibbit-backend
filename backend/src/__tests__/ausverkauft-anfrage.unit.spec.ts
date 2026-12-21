/**
 * Anfrage für ausverkaufte Artikel: Schema, Bestandsregel, Doppelsperre,
 * Mail-Darstellung und Route samt aller Grenzen.
 */

import { MENGE_MAX, PostAusverkauftAnfrageSchema } from "../api/store/ausverkauft-anfrage/validators"
import {
  AUSVERKAUFT_ANFRAGE_LIMITS,
  createDuplikatSperre,
  istAusverkauft,
  renderAusverkauftAnfrage,
} from "../lib/ausverkauft-anfrage"

describe("PostAusverkauftAnfrageSchema", () => {
  const gueltig = { product_id: "prod_01HABC", variant_id: "variant_01HXYZ", menge: 12, email: " kunde@example.ch " }

  it("nimmt eine gültige Anfrage an und trimmt", () => {
    const r = PostAusverkauftAnfrageSchema.safeParse(gueltig)
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.email).toBe("kunde@example.ch")
  })

  it("braucht weder Variante noch E-Mail (das prüft die Route)", () => {
    const r = PostAusverkauftAnfrageSchema.safeParse({ product_id: "prod_1", menge: 1, variant_id: "", email: "" })
    expect(r.success).toBe(true)
    if (r.success) {
      expect(r.data.variant_id).toBeUndefined()
      expect(r.data.email).toBeUndefined()
    }
  })

  it("lehnt Mengen ausserhalb 1–100 und Kommazahlen ab", () => {
    for (const menge of [0, -1, MENGE_MAX + 1, 1.5, "3", undefined]) {
      expect(PostAusverkauftAnfrageSchema.safeParse({ ...gueltig, menge }).success).toBe(false)
    }
    expect(PostAusverkauftAnfrageSchema.safeParse({ ...gueltig, menge: MENGE_MAX }).success).toBe(true)
  })

  it("lehnt fremde ID-Formate ab", () => {
    for (const product_id of ["", "variant_1", "prod_", "prod_1;drop", "prod_" + "a".repeat(65), "../prod_1"]) {
      expect(PostAusverkauftAnfrageSchema.safeParse({ ...gueltig, product_id }).success).toBe(false)
    }
    for (const variant_id of ["prod_1", "variant_<x>", "variant_"]) {
      expect(PostAusverkauftAnfrageSchema.safeParse({ ...gueltig, variant_id }).success).toBe(false)
    }
  })

  it("lehnt ungültige oder zu lange E-Mail ab", () => {
    expect(PostAusverkauftAnfrageSchema.safeParse({ ...gueltig, email: "kein-at" }).success).toBe(false)
    expect(PostAusverkauftAnfrageSchema.safeParse({ ...gueltig, email: "a@b" }).success).toBe(false)
    const lang = "a".repeat(250) + "@b.ch"
    expect(PostAusverkauftAnfrageSchema.safeParse({ ...gueltig, email: lang }).success).toBe(false)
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
  const basis = {
    produkt: { id: "prod_1", title: "OCB Papers", handle: "ocb-papers" },
    variante: { id: "variant_1", title: "Box", sku: "OCB-BOX" },
    mehrereVarianten: true,
    menge: 40,
    email: "kunde@example.ch",
  }

  it("Betreff mit Artikel, Variante und Menge; Text und HTML mit allen Angaben", () => {
    const m = renderAusverkauftAnfrage(basis, zeit, env)
    expect(m.subject).toBe("Nachbestell-Anfrage: OCB Papers (Box) – 40 Stk.")
    for (const teil of [
      "Artikel: OCB Papers",
      "Variante: Box",
      "SKU: OCB-BOX",
      "Menge: 40 Stk.",
      "E-Mail: kunde@example.ch",
      "Von: Gast (ohne Konto)",
      "Im Admin: https://api.jibbit.ch/app/products/prod_1",
      "Im Shop: https://jibbit.ch/products/ocb-papers",
      "21.12.2026, 11:15 Uhr",
      "Unverbindlich",
    ]) {
      expect(m.text).toContain(teil)
    }
    expect(m.html).toContain('href="mailto:kunde@example.ch"')
    expect(m.html).toContain('href="https://api.jibbit.ch/app/products/prod_1"')
    expect(m.html).toContain('href="https://jibbit.ch/products/ocb-papers"')
  })

  it("ohne Variante im Betreff bei nur einer Variante; Konto mit Name und Admin-Link", () => {
    const m = renderAusverkauftAnfrage(
      { ...basis, mehrereVarianten: false, kunde: { id: "cus_1", name: "Anna Muster" } },
      zeit,
      env
    )
    expect(m.subject).toBe("Nachbestell-Anfrage: OCB Papers – 40 Stk.")
    expect(m.text).toContain("Von: Anna Muster, Kundenkonto (https://api.jibbit.ch/app/customers/cus_1)")
    expect(m.html).toContain('href="https://api.jibbit.ch/app/customers/cus_1"')
  })

  it("escaped HTML und entfernt Steuerzeichen (auch im Betreff)", () => {
    const m = renderAusverkauftAnfrage(
      {
        ...basis,
        produkt: { id: "prod_1", title: '<img src=x onerror="alert(1)">\r\nBcc: x@y.ch', handle: "a&b" },
        variante: { id: "variant_1", title: "<b>Box</b>", sku: "<i>" },
        kunde: { id: "cus_1", name: "<script>" },
      },
      zeit,
      env
    )
    expect(m.html).not.toMatch(/<img|<b>|<i>|<script>/)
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
    kunde?: { id: string; email?: string; first_name?: string; last_name?: string } | null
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
              variants: varianten.map((vid, i) => ({
                id: vid,
                title: i === 0 ? "Einzeln" : "Box",
                sku: `SKU-${vid}`,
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
      if (entity === "customer") {
        const k = opts.kunde
        return { data: k && k.id === filters.id ? [k] : [] }
      }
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
        validatedBody: { product_id: "prod_P1", menge: 30, email: "kunde@example.ch", ...body },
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

  it("Gast: eine Mail pro Empfänger mit Angaben aus der Datenbank, 204, keine Adresse im Log", async () => {
    const { logger, createNotifications, mkReq, call } = setup()
    const res = await call(mkReq("1.2.3.4", { product_id: "prod_P1", variant_id: "variant_P1A", menge: 30 }))
    expect(res.status).toHaveBeenCalledWith(204)
    expect(createNotifications).toHaveBeenCalledTimes(2)
    const an = createNotifications.mock.calls.map((c: any[]) => c[0].to).sort()
    expect(an).toEqual(["chef@jibbit.ch", "shop@jibbit.ch"])
    const n = createNotifications.mock.calls[0][0]
    expect(n.template).toBe("ausverkauft-anfrage")
    expect(n.resource_id).toBe("prod_P1")
    expect(n.content.subject).toBe("Nachbestell-Anfrage: Papers prod_P1 – 30 Stk.")
    expect(n.content.text).toContain("Variante: Einzeln")
    expect(n.content.text).toContain("SKU: SKU-variant_P1A")
    expect(n.content.text).toContain("E-Mail: kunde@example.ch")
    expect(n.content.text).toContain("https://api.jibbit.ch/app/products/prod_P1")
    expect(n.content.text).toContain("https://jibbit.ch/products/papers-prod_P1")
    // In der Datenbank landet nichts Persönliches.
    expect(JSON.stringify(n.data ?? {})).not.toContain("kunde@example.ch")
    const logs = logsVon(logger)
    expect(logs).toContain("[ausverkauft-anfrage] gesendet")
    expect(logs).not.toContain("kunde@example.ch")
  })

  it("Gast ohne E-Mail: 400, keine Mail", async () => {
    const { createNotifications, mkReq, call } = setup()
    const res = await call(mkReq("1.2.3.4", { email: undefined }))
    expect(res.status).toHaveBeenCalledWith(400)
    expect(createNotifications).not.toHaveBeenCalled()
  })

  it("angemeldet: Adresse und Name aus dem Konto, die mitgeschickte wird ignoriert", async () => {
    const { createNotifications, mkReq, call, logger } = setup({
      kunde: { id: "cus_1", email: "konto@example.ch", first_name: "Anna", last_name: "Muster" },
    })
    const res = await call(
      mkReq("1.2.3.4", { email: "fremd@example.ch" }, { auth_context: { actor_type: "customer", actor_id: "cus_1" } })
    )
    expect(res.status).toHaveBeenCalledWith(204)
    const text = createNotifications.mock.calls[0][0].content.text as string
    expect(text).toContain("E-Mail: konto@example.ch")
    expect(text).not.toContain("fremd@example.ch")
    expect(text).toContain("Anna Muster, Kundenkonto")
    expect(text).toContain("https://api.jibbit.ch/app/customers/cus_1")
    expect(logsVon(logger)).not.toContain("konto@example.ch")
  })

  it("angemeldet, aber kein Konto mehr: 401", async () => {
    const { createNotifications, mkReq, call } = setup({ kunde: null })
    const res = await call(mkReq("1.2.3.4", {}, { auth_context: { actor_type: "customer", actor_id: "cus_weg" } }))
    expect(res.status).toHaveBeenCalledWith(401)
    expect(createNotifications).not.toHaveBeenCalled()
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

  it("Variante eines anderen Artikels oder fehlende Wahl bei mehreren Varianten: 400", async () => {
    const { createNotifications, mkReq, call } = setup({ zweiVarianten: true })
    expect((await call(mkReq("1.2.3.4", { variant_id: "variant_ANDERESA" }))).status).toHaveBeenCalledWith(400)
    expect((await call(mkReq("1.2.3.4", { variant_id: undefined }))).status).toHaveBeenCalledWith(400)
    expect(createNotifications).not.toHaveBeenCalled()
    // Mit gültiger Variante klappt es, und die Variante steht im Betreff.
    const ok = await call(mkReq("1.2.3.4", { variant_id: "variant_P1B" }))
    expect(ok.status).toHaveBeenCalledWith(204)
    expect(createNotifications.mock.calls[0][0].content.subject).toBe("Nachbestell-Anfrage: Papers prod_P1 (Box) – 30 Stk.")
  })

  it("vorrätiger Artikel: 409, keine Mail — auch wenn nur eine Variante Bestand hat", async () => {
    const voll = setup({ verfuegbar: () => 5 })
    expect((await voll.call(voll.mkReq("1.2.3.4"))).status).toHaveBeenCalledWith(409)
    const teilweise = setup({ zweiVarianten: true, verfuegbar: (vid) => (vid.endsWith("B") ? 2 : 0) })
    expect(
      (await teilweise.call(teilweise.mkReq("1.2.3.4", { variant_id: "variant_P1A" }))).status
    ).toHaveBeenCalledWith(409)
    const ohneBestandsfuehrung = setup({ manageInventory: false })
    expect((await ohneBestandsfuehrung.call(ohneBestandsfuehrung.mkReq("1.2.3.4"))).status).toHaveBeenCalledWith(409)
    for (const s of [voll, teilweise, ohneBestandsfuehrung]) expect(s.createNotifications).not.toHaveBeenCalled()
  })

  it(`pro Adresse höchstens ${AUSVERKAUFT_ANFRAGE_LIMITS.proAdresse.max} pro Stunde, dann 429 mit Retry-After`, async () => {
    const { mkReq, call, graph } = setup()
    const max = AUSVERKAUFT_ANFRAGE_LIMITS.proAdresse.max
    for (let i = 0; i < max; i++) {
      const res = await call(mkReq("5.5.5.5", { product_id: `prod_X${i}`, email: `k${i}@example.ch` }))
      expect(res.status).toHaveBeenCalledWith(204)
    }
    const graphVorher = graph.mock.calls.length
    const res = await call(mkReq("5.5.5.5", { product_id: "prod_XX", email: "neu@example.ch" }))
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.setHeader).toHaveBeenCalledWith("Retry-After", expect.any(String))
    // Abgelehnt, bevor die Datenbank gefragt wird.
    expect(graph.mock.calls.length).toBe(graphVorher)
    expect((await call(mkReq("6.6.6.6", { product_id: "prod_XX", email: "neu@example.ch" }))).status).toHaveBeenCalledWith(204)
  })

  it("ohne erkennbare Adresse: 429 (fällt zu)", async () => {
    const { mkReq, call, createNotifications } = setup()
    expect((await call(mkReq(null))).status).toHaveBeenCalledWith(429)
    expect(createNotifications).not.toHaveBeenCalled()
  })

  it("dieselbe Anfrage binnen 24 h: 204 ohne zweite Mail — per Adresse und per E-Mail", async () => {
    const { mkReq, call, createNotifications, logger } = setup()
    expect((await call(mkReq("7.7.7.7"))).status).toHaveBeenCalledWith(204)
    expect(createNotifications).toHaveBeenCalledTimes(2) // zwei Empfänger
    // Gleiche Adresse, gleicher Artikel, andere E-Mail.
    expect((await call(mkReq("7.7.7.7", { email: "anders@example.ch" }))).status).toHaveBeenCalledWith(204)
    // Andere Adresse, gleiche E-Mail (gross geschrieben), gleicher Artikel.
    expect((await call(mkReq("8.8.8.8", { email: "KUNDE@example.ch" }))).status).toHaveBeenCalledWith(204)
    expect(createNotifications).toHaveBeenCalledTimes(2)
    expect(logsVon(logger)).toContain("doppelt, keine Mail")
    // Ein anderer Artikel geht durch.
    expect((await call(mkReq("7.7.7.7", { product_id: "prod_P2" }))).status).toHaveBeenCalledWith(204)
    expect(createNotifications).toHaveBeenCalledTimes(4)
  })

  it("ging die Mail nicht raus: 502, und ein zweiter Versuch ist nicht gesperrt", async () => {
    const kaputt = setup({ sendOk: false })
    const res = await kaputt.call(kaputt.mkReq("9.9.9.9"))
    expect(res.status).toHaveBeenCalledWith(502)
    expect(logsVon(kaputt.logger)).not.toContain("kunde@example.ch")
    // Gleiches Modul, Versand klappt wieder: dieselbe Anfrage wird zugestellt.
    const heil = setup()
    expect((await heil.call(heil.mkReq("9.9.9.9"))).status).toHaveBeenCalledWith(204)
    expect(heil.createNotifications).toHaveBeenCalled()
  })

  it(`pro E-Mail höchstens ${AUSVERKAUFT_ANFRAGE_LIMITS.proEmail.max} pro Tag, auch über viele Adressen`, async () => {
    const { mkReq, call } = setup()
    const max = AUSVERKAUFT_ANFRAGE_LIMITS.proEmail.max
    for (let i = 0; i < max; i++) {
      expect((await call(mkReq(`10.0.0.${i + 1}`, { product_id: `prod_E${i}` }))).status).toHaveBeenCalledWith(204)
    }
    const res = await call(mkReq("10.0.1.1", { product_id: "prod_EX" }))
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.setHeader).toHaveBeenCalledWith("Retry-After", expect.any(String))
  })

  it(`für alle zusammen höchstens ${AUSVERKAUFT_ANFRAGE_LIMITS.insgesamt.max} pro Stunde`, async () => {
    const { mkReq, call, createNotifications, logger } = setup()
    const max = AUSVERKAUFT_ANFRAGE_LIMITS.insgesamt.max
    for (let i = 0; i < max; i++) {
      const res = await call(mkReq(`20.0.0.${i + 1}`, { product_id: `prod_G${i}`, email: `g${i}@example.ch` }))
      expect(res.status).toHaveBeenCalledWith(204)
    }
    const res = await call(mkReq("20.0.1.1", { product_id: "prod_GX", email: "gx@example.ch" }))
    expect(res.status).toHaveBeenCalledWith(429)
    expect(createNotifications).toHaveBeenCalledTimes(max * 2)
    expect(logsVon(logger)).toContain("Obergrenze für alle erreicht")
  })
})
