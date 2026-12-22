/**
 * Der Zahlungsablauf gegen ein echtes Medusa mit Postgres und Redis:
 * Kasse → Bezahlseite von zahls.ch → Webhook → Bestellung. zahls.ch ist
 * nachgespielt (../zahls-nachgespielt.ts), es fliesst nie Geld. Die Aufrufe
 * sind dieselben wie im Shop (jibbit-frontend, lib/checkout/).
 */
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createPromotionsWorkflow } from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"

import { ZAHLS_PROVIDER_ID, ZAHLS_WEBHOOK_PATH } from "../../src/lib/zahls-plugin"
import seed from "../../src/scripts/seed"
import { NachgespieltesZahls, signiere, TEST_ZUGANG } from "../zahls-nachgespielt"

jest.setTimeout(60 * 1000)

// Beim Laden der Konfiguration nötig, darum hier und nicht über `env`.
Object.assign(process.env, TEST_ZUGANG)
for (const name of ["STORE_CORS", "ADMIN_CORS", "AUTH_CORS"]) {
  process.env[name] ??= "http://localhost:9000"
}

const CODE = "JIBBIT20"
// Preise aus src/scripts/seed.ts, Porto aus medusa-config.ts.
const HEFTCHEN = { sku: "RAW-CLS-KSS-1", preis: 2.5 }
const ASCHENBECHER = { sku: "DUB-ASB-XL-CLR", preis: 24.9 }
const PORTO = 4.5

const zahls = new NachgespieltesZahls()

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer, utils }) => {
    let headers: Record<string, string>
    let regionId: string
    let lfd = 0

    const query = () => getContainer().resolve(ContainerRegistrationKeys.QUERY)

    beforeAll(async () => {
      zahls.start()
      const container = getContainer()
      await seed({ container, args: [] })
      await createPromotionsWorkflow(container).run({
        input: {
          promotionsData: [
            {
              code: CODE,
              type: "standard",
              status: "active",
              is_automatic: false,
              application_method: {
                type: "percentage",
                target_type: "items",
                allocation: "across",
                value: 20,
              },
              // Wie im Admin angelegt: jibbit-frontend, docs/rabattcodes.md
              campaign: {
                name: CODE,
                campaign_identifier: CODE,
                budget: { type: "use_by_attribute", attribute: "customer_id", limit: 1 },
              },
            },
          ],
        },
      })

      const { data: keys } = await query().graph({
        entity: "api_key",
        fields: ["token"],
        filters: { type: "publishable" },
      })
      headers = { "x-publishable-api-key": keys[0].token }
      const { data: regionen } = await query().graph({ entity: "region", fields: ["id"] })
      regionId = regionen[0].id

      // Medusa wartet sonst 5 s je Webhook.
      const payment = container.resolve(Modules.PAYMENT) as any
      payment.options = { ...payment.options, webhook_delay: 50 }
    })

    beforeEach(() => {
      zahls.geldbewegungen.length = 0
    })

    afterAll(() => zahls.stop())

    const store = async (method: string, url: string, data?: unknown, token?: string) =>
      api.request({
        method,
        url: `/store${url}`,
        data,
        validateStatus: () => true,
        headers: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      })

    const ok = async (...args: Parameters<typeof store>) => {
      const res = await store(...args)
      expect([args[0], args[1], res.status, res.data?.message]).toEqual([args[0], args[1], 200, undefined])
      return res.data
    }

    const konto = async () => {
      const zugang = { email: `kundin-${++lfd}@example.test`, password: "Test-Passwort-1" }
      const reg = await api.post("/auth/customer/emailpass/register", zugang)
      await ok("POST", "/customers", { email: zugang.email }, reg.data.token)
      return (await api.post("/auth/customer/emailpass", zugang)).data.token as string
    }

    type Wunsch = { artikel?: typeof HEFTCHEN; menge?: number; token?: string; code?: string; abholung?: boolean }

    const warenkorb = async ({ artikel = HEFTCHEN, menge = 1, token, code, abholung }: Wunsch = {}) => {
      const { data: varianten } = await query().graph({
        entity: "product_variant",
        fields: ["id"],
        filters: { sku: artikel.sku },
      })
      const { cart } = await ok("POST", "/carts", { region_id: regionId })
      const pfad = `/carts/${cart.id}`
      await ok("POST", `${pfad}/line-items`, { variant_id: varianten[0].id, quantity: menge })
      if (token) await ok("POST", `${pfad}/customer`, {}, token)
      const adresse = {
        first_name: "Jana",
        last_name: "Muster",
        address_1: "Musterweg 1",
        postal_code: "8001",
        city: "Zürich",
        country_code: "ch",
      }
      await ok("POST", pfad, {
        email: "kundin@example.test",
        shipping_address: adresse,
        billing_address: adresse,
        metadata: { pickup: Boolean(abholung) },
      })
      const { shipping_options } = await ok("GET", `/shipping-options?cart_id=${cart.id}`)
      const option = shipping_options.find((o: any) => Boolean(o.data?.pickup) === Boolean(abholung))
      await ok("POST", `${pfad}/shipping-methods`, { option_id: option.id })
      if (code) await ok("POST", `${pfad}/promotions`, { promo_codes: [code] })
      return cart.id as string
    }

    const lade = async (cartId: string) =>
      (await ok("GET", `/carts/${cartId}?fields=total,item_total,shipping_total,discount_total,completed_at,promotions.code`))
        .cart

    /** «Jetzt kaufen»: legt die Zahlung bei zahls.ch an und liefert deren Nummer. */
    const zurBezahlseite = async (cartId: string) => {
      const { payment_collection } = await ok("POST", "/payment-collections", { cart_id: cartId })
      const res = await ok("POST", `/payment-collections/${payment_collection.id}/payment-sessions`, {
        provider_id: ZAHLS_PROVIDER_ID,
      })
      const { data } = res.payment_collection.payment_sessions[0]
      expect(data.link).toBe(zahls.gateway(data.id).link)
      return data.id as string
    }

    const webhook = async (body: string, signatur: string | undefined = signiere(body)) => {
      const res = await api.post(ZAHLS_WEBHOOK_PATH, body, {
        headers: {
          "content-type": "application/json",
          ...(signatur ? { "x-webhook-signature": signatur } : {}),
        },
        transformRequest: [(d: string) => d],
      })
      expect(res.status).toBe(200)
    }

    /** Wartet, bis alle Ereignisse samt Folgeereignissen verarbeitet sind. */
    const verarbeitet = async () => {
      const { queue_ } = getContainer().resolve(Modules.EVENT_BUS) as any
      for (let ruhig = 0; ruhig < 3; ) {
        const offen = await queue_.getJobCountByTypes("wait", "active", "delayed", "prioritized")
        await utils.waitWorkflowExecutions()
        ruhig = offen === 0 ? ruhig + 1 : 0
        await new Promise((r) => setTimeout(r, 25))
      }
    }

    const bestellungen = async () => {
      const { data } = await query().graph({
        entity: "order",
        fields: [
          "id",
          "total",
          "shipping_total",
          "discount_total",
          "summary.*",
          "payment_collections.status",
          "payment_collections.payments.amount",
          "payment_collections.payments.captured_at",
          "payment_collections.payments.captures.amount",
        ],
      })
      return data as any[]
    }

    const zahl = (wert: unknown) => Number(wert)

    /** Genau eine Bestellung, vollständig und genau einmal bezahlt. */
    const einmalBezahlt = async (total: number) => {
      const alle = await bestellungen()
      expect(alle).toHaveLength(1)
      const [bestellung] = alle
      expect(zahl(bestellung.total)).toBe(total)
      expect(zahl(bestellung.summary.paid_total)).toBe(total)
      const zahlungen = bestellung.payment_collections.flatMap((p: any) => p.payments)
      expect(zahlungen).toHaveLength(1)
      expect(zahlungen[0].captured_at).toBeTruthy()
      expect(zahlungen[0].captures.map((c: any) => zahl(c.amount))).toEqual([total])
      expect(zahls.geldbewegungen).toEqual([])
      return bestellung
    }

    const nichtsBestellt = async (cartId: string) => {
      expect(await bestellungen()).toEqual([])
      expect((await lade(cartId)).completed_at).toBeNull()
      expect(zahls.geldbewegungen).toEqual([])
    }

    describe("Zahlung über zahls.ch", () => {
      it("bezahlt: der Webhook legt die Bestellung an, die Rückkehr zeigt dieselbe", async () => {
        const cartId = await warenkorb({ menge: 2 })
        const id = await zurBezahlseite(cartId)
        expect(zahls.gateway(id)).toMatchObject({ amount: 950, currency: "CHF", status: "waiting" })

        await webhook(zahls.beende(id, "confirmed"))
        await verarbeitet()
        const { id: orderId } = await einmalBezahlt(2 * HEFTCHEN.preis + PORTO)

        const { type, order } = await ok("POST", `/carts/${cartId}/complete`)
        expect([type, order.id]).toEqual(["order", orderId])
        await einmalBezahlt(2 * HEFTCHEN.preis + PORTO)
      })

      it("bezahlt: die Kundin ist vor dem Webhook zurück", async () => {
        const cartId = await warenkorb()
        const meldung = zahls.beende(await zurBezahlseite(cartId), "confirmed")

        expect((await ok("POST", `/carts/${cartId}/complete`)).type).toBe("order")
        await webhook(meldung)
        await verarbeitet()
        await einmalBezahlt(HEFTCHEN.preis + PORTO)
      })

      it.each(["cancelled", "declined", "failed"])("%s: keine Bestellung, neuer Versuch klappt", async (status) => {
        const cartId = await warenkorb()
        await webhook(zahls.beende(await zurBezahlseite(cartId), status))
        await verarbeitet()
        await nichtsBestellt(cartId)

        await store("POST", `/carts/${cartId}/complete`)
        await verarbeitet()
        await nichtsBestellt(cartId)

        await webhook(zahls.beende(await zurBezahlseite(cartId), "confirmed"))
        await verarbeitet()
        await einmalBezahlt(HEFTCHEN.preis + PORTO)
      })

      it("Meldung «waiting»: keine Bestellung", async () => {
        const cartId = await warenkorb()
        await webhook(zahls.beende(await zurBezahlseite(cartId), "waiting"))
        await verarbeitet()
        await nichtsBestellt(cartId)
      })

      // OFFENER FEHLER, seit Medusa 2.14: Das Plugin meldet beim Abschliessen
      // «pending_authorization», und Medusa legt dafür eine unbezahlte Bestellung an.
      // Ist er behoben, wird dieser Test rot: dann `.failing` entfernen.
      it.failing("nicht bezahlt: wer die Dankesseite von Hand öffnet, bekommt keine Bestellung", async () => {
        const cartId = await warenkorb()
        await zurBezahlseite(cartId)
        await store("POST", `/carts/${cartId}/complete`)
        await verarbeitet()
        await nichtsBestellt(cartId)
      })

      it("falsche, fremde oder fehlende Signatur: nichts passiert", async () => {
        const cartId = await warenkorb()
        const id = await zurBezahlseite(cartId)
        const meldung = zahls.erfundeneMeldung(id, "confirmed")
        await webhook(meldung, "00".repeat(32))
        await webhook(meldung, signiere(meldung, "anderes-geheimnis"))
        await webhook(meldung, signiere(`${meldung} `))
        await webhook(meldung, "")
        await verarbeitet()
        await nichtsBestellt(cartId)
      })

      it("doppelter Webhook, gleichzeitig und später: eine Bestellung, einmal verbucht", async () => {
        const cartId = await warenkorb()
        const meldung = zahls.beende(await zurBezahlseite(cartId), "confirmed")
        await Promise.all([webhook(meldung), webhook(meldung)])
        await verarbeitet()
        await webhook(meldung)
        await verarbeitet()
        await einmalBezahlt(HEFTCHEN.preis + PORTO)
      })

      // OFFENER FEHLER: Medusa verbucht den Betrag des Warenkorbs und vergleicht ihn
      // nie mit dem bezahlten. Von aussen nicht auslösbar, die Meldung ist signiert
      // und den Betrag gibt der Shop vor. Behoben: `.failing` entfernen.
      it.failing("falscher Betrag: zu wenig bezahlt gibt keine bezahlte Bestellung", async () => {
        const cartId = await warenkorb()
        const id = await zurBezahlseite(cartId)
        await webhook(zahls.beende(id, "confirmed", 1))
        await verarbeitet()
        await nichtsBestellt(cartId)
      })

      it("Warenkorb nach der Bezahlseite geändert: die alte Zahlung gilt nicht für den neuen Inhalt", async () => {
        const cartId = await warenkorb()
        const alt = await zurBezahlseite(cartId)
        const meldung = zahls.beende(alt, "confirmed")
        const { data: varianten } = await query().graph({
          entity: "product_variant",
          fields: ["id"],
          filters: { sku: ASCHENBECHER.sku },
        })
        await ok("POST", `/carts/${cartId}/line-items`, { variant_id: varianten[0].id, quantity: 1 })
        await webhook(meldung)
        await verarbeitet()
        for (const b of await bestellungen()) {
          expect(zahl(b.summary.paid_total)).toBeLessThan(zahl(b.total))
        }
      })

      it(`${CODE} gilt einmal pro Konto, und erst eine Bestellung verbraucht ihn`, async () => {
        const wunsch = { artikel: ASCHENBECHER, token: await konto(), code: CODE }
        const total = 24.9 - 4.98 + PORTO

        // Eingelöst und liegen gelassen: zählt nicht.
        expect((await lade(await warenkorb(wunsch))).promotions).toHaveLength(1)

        const erster = await warenkorb(wunsch)
        const zweiter = await warenkorb(wunsch)
        expect(zahl((await lade(erster)).total)).toBeCloseTo(total, 5)
        const id = await zurBezahlseite(erster)
        expect(zahls.gateway(id).amount).toBe(2442)
        await webhook(zahls.beende(id, "confirmed"))
        await verarbeitet()
        const [bestellung] = await bestellungen()
        expect(zahl(bestellung.total)).toBeCloseTo(total, 5)
        expect(zahl(bestellung.summary.paid_total)).toBeCloseTo(total, 5)

        // Der zweite Warenkorb hatte den Code schon: vor der Zahlung rechnet der Shop neu.
        await ok("POST", `/carts/${zweiter}`, { metadata: { rabatt_geprueft_am: "jetzt" } })
        for (const cartId of [zweiter, await warenkorb(wunsch)]) {
          const cart = await lade(cartId)
          expect(cart.promotions ?? []).toEqual([])
          expect(zahl(cart.total)).toBe(ASCHENBECHER.preis + PORTO)
        }

        const anderes = await lade(await warenkorb({ ...wunsch, token: await konto() }))
        expect(zahl(anderes.total)).toBeCloseTo(total, 5)
      })

      it("Abholung im Laden: kein Porto, weder bei zahls.ch noch auf der Bestellung", async () => {
        const cartId = await warenkorb({ abholung: true })
        const id = await zurBezahlseite(cartId)
        expect(zahls.gateway(id).amount).toBe(250)
        await webhook(zahls.beende(id, "confirmed"))
        await verarbeitet()
        expect(zahl((await einmalBezahlt(HEFTCHEN.preis)).shipping_total)).toBe(0)
      })
    })
  },
})
