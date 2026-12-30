/**
 * Nachbestellung: Adapter gegen nachgebaute Lieferanten-Shops, Beleg,
 * Grenzen, Protokoll. Keine echten Netzanfragen — fetch ist ersetzt.
 */
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { pruefeBeleg, stelleBelegAus } from "../lib/nachbestellung/bestaetigung"
import { _zuruecksetzen, bestellen, vorschau } from "../lib/nachbestellung/dienst"
import { erkenneLieferant, nachbestellbareEintraege } from "../lib/nachbestellung/erkennung"
import { HemagnovaAdapter } from "../lib/nachbestellung/hemagnova"
import { leseKonfig } from "../lib/nachbestellung/konfig"
import {
  bestellfelder,
  bestellnummerAus,
  KnistermannAdapter,
  summenAus,
} from "../lib/nachbestellung/knistermann"
import { leseProtokoll } from "../lib/nachbestellung/protokoll"
import { betrag, Sitzung } from "../lib/nachbestellung/sitzung"
import { NachbestellFehler } from "../lib/nachbestellung/typen"

type Aufruf = { methode: string; pfad: string; body: string; header: Record<string, string> }

// ─── Nachbau Hemag Nova (Magento GraphQL) ─────────────────────────

function hemagShop(
  optionen: {
    vorhandeneArtikel?: number
    mengeAnpassen?: number
    versandarten?: number
    gesamt?: number
    placeOrderFehler?: string
  } = {}
) {
  const aufrufe: { query: string; variables: any; auth?: string }[] = []
  let items: { uid: string; quantity: number; sku: string }[] = Array.from(
    { length: optionen.vorhandeneArtikel ?? 0 },
    (_, i) => ({ uid: `alt${i}`, quantity: 1, sku: `ALT${i}` })
  )
  let platziert = false
  const cart = () => ({
    id: "cart-1",
    itemsV2: {
      total_count: items.length,
      items: items.map((i) => ({
        uid: i.uid,
        quantity: i.quantity,
        product: { sku: i.sku, name: `Produkt ${i.sku}` },
        prices: { price: { value: 16.5 }, row_total: { value: 16.5 * i.quantity } },
      })),
    },
  })
  const versand = Array.from({ length: optionen.versandarten ?? 1 }, (_, i) => ({
    carrier_code: `post${i}`,
    method_code: "std",
    carrier_title: `Post ${i}`,
    method_title: "Standard",
    available: true,
  }))
  const antwort = (q: string, v: any): any => {
    if (q.includes("generateCustomerToken")) {
      return v.p === "richtig"
        ? { data: { generateCustomerToken: { token: "tok" } } }
        : { errors: [{ message: "The account sign-in was incorrect" }] }
    }
    if (q.includes("revokeCustomerToken")) return { data: { revokeCustomerToken: { result: true } } }
    if (q.includes("addProductsToCart")) {
      for (const it of v.i) {
        items.push({ uid: `u-${it.sku}`, quantity: optionen.mengeAnpassen ?? it.quantity, sku: it.sku })
      }
      return { data: { addProductsToCart: { cart: cart(), user_errors: [] } } }
    }
    if (q.includes("removeItemFromCart")) {
      items = items.filter((i) => i.uid !== v.u)
      return { data: { removeItemFromCart: { cart: { id: "cart-1" } } } }
    }
    if (q.includes("customer {") && q.includes("addresses")) {
      return { data: { customer: { addresses: [{ id: 7, default_shipping: true, default_billing: true }] } } }
    }
    if (q.includes("setShippingAddressesOnCart") || q.includes("setBillingAddressOnCart") ||
        q.includes("setShippingMethodsOnCart") || q.includes("setPaymentMethodOnCart")) {
      return { data: {} }
    }
    if (q.includes("placeOrder")) {
      if (optionen.placeOrderFehler) {
        return { data: { placeOrder: { orderV2: null, errors: [{ message: optionen.placeOrderFehler }] } } }
      }
      platziert = true
      items = []
      return { data: { placeOrder: { orderV2: { number: "90030099999" }, errors: [] } } }
    }
    if (q.includes("available_shipping_methods")) {
      return {
        data: {
          customerCart: {
            shipping_addresses: [{ available_shipping_methods: versand }],
            available_payment_methods: [{ code: "checkmo", title: "Rechnung" }],
          },
        },
      }
    }
    if (q.includes("grand_total")) {
      const sub = items.reduce((s, i) => s + 16.5 * i.quantity, 0)
      return {
        data: {
          customerCart: {
            ...cart(),
            prices: {
              grand_total: { value: optionen.gesamt ?? sub + 9 },
              subtotal_excluding_tax: { value: sub },
            },
            shipping_addresses: [{ selected_shipping_method: { amount: { value: 9 } } }],
          },
        },
      }
    }
    if (q.includes("customerCart")) return { data: { customerCart: cart() } }
    throw new Error(`unerwartete Abfrage: ${q}`)
  }
  const fetchFn = (async (url: URL, init: RequestInit) => {
    const { query, variables } = JSON.parse(String(init.body))
    const auth = (init.headers as Record<string, string>).authorization
    aufrufe.push({ query, variables, auth })
    expect(String(url)).toBe("https://shop.hemagnova.ch/graphql")
    return new Response(JSON.stringify(antwort(query, variables ?? {})), {
      headers: { "content-type": "application/json" },
    })
  }) as unknown as typeof fetch
  return {
    fetchFn,
    aufrufe,
    get items() {
      return items
    },
    get platziert() {
      return platziert
    },
  }
}

const hemagKonfig = { url: "https://shop.hemagnova.ch", email: "a@b.ch", passwort: "richtig" }

describe("HemagnovaAdapter", () => {
  it("liest den echten Betrag und leert den Warenkorb danach wieder", async () => {
    const shop = hemagShop()
    const korb = await new HemagnovaAdapter(hemagKonfig, shop.fetchFn).vorbereiten([
      { artikelnummer: "RB7321", menge: 10 },
    ])
    expect(korb.gesamt).toBe(174)
    expect(korb.zwischensumme).toBe(165)
    expect(korb.versand).toBe(9)
    expect(korb.positionen[0]).toMatchObject({ name: "Produkt RB7321", menge: 10, stueckpreis: 16.5 })
    expect(korb.versandart).toBe("Post 0 – Standard")
    expect(korb.zahlart).toBe("Rechnung")
    expect(shop.items).toEqual([])
    expect(shop.platziert).toBe(false)
    expect(shop.aufrufe.at(-1)!.query).toContain("revokeCustomerToken")
    // Token nur nach dem Login, und die Zugangsdaten nur im Login.
    expect(shop.aufrufe[0].auth).toBeUndefined()
    expect(shop.aufrufe.slice(1).every((a) => a.auth === "Bearer tok")).toBe(true)
    expect(shop.aufrufe.slice(1).some((a) => JSON.stringify(a.variables).includes("richtig"))).toBe(false)
  })

  it("fasst einen Warenkorb mit fremden Artikeln nicht an", async () => {
    const shop = hemagShop({ vorhandeneArtikel: 2 })
    await expect(
      new HemagnovaAdapter(hemagKonfig, shop.fetchFn).vorbereiten([{ artikelnummer: "RB7321", menge: 1 }])
    ).rejects.toThrow(/nicht leer \(2 Artikel\)/)
    expect(shop.items).toHaveLength(2)
    expect(shop.aufrufe.some((a) => a.query.includes("removeItemFromCart"))).toBe(false)
  })

  it("bricht ab, wenn der Shop die Menge still ändert", async () => {
    const shop = hemagShop({ mengeAnpassen: 12 })
    await expect(
      new HemagnovaAdapter(hemagKonfig, shop.fetchFn).vorbereiten([{ artikelnummer: "RB7321", menge: 10 }])
    ).rejects.toThrow(/auf 12 geändert/)
    expect(shop.items).toEqual([])
  })

  it("verlangt eine Einstellung, wenn es mehrere Versandarten gibt — und nennt sie", async () => {
    const shop = hemagShop({ versandarten: 2 })
    await expect(
      new HemagnovaAdapter(hemagKonfig, shop.fetchFn).vorbereiten([{ artikelnummer: "RB7321", menge: 1 }])
    ).rejects.toThrow(/HEMAGNOVA_VERSANDART.*«post0\/std».*«post1\/std»/)
    const mitWahl = hemagShop({ versandarten: 2 })
    const korb = await new HemagnovaAdapter(
      { ...hemagKonfig, versandart: "post1/std" },
      mitWahl.fetchFn
    ).vorbereiten([{ artikelnummer: "RB7321", menge: 1 }])
    expect(korb.versandart).toBe("Post 1 – Standard")
  })

  it("meldet falsche Zugangsdaten verständlich", async () => {
    const shop = hemagShop()
    await expect(
      new HemagnovaAdapter({ ...hemagKonfig, passwort: "falsch" }, shop.fetchFn).vorbereiten([
        { artikelnummer: "RB7321", menge: 1 },
      ])
    ).rejects.toThrow(/Login bei Hemag Nova fehlgeschlagen/)
  })

  it("Probelauf: alles ausser placeOrder", async () => {
    const shop = hemagShop()
    const r = await new HemagnovaAdapter(hemagKonfig, shop.fetchFn).bestellen(
      [{ artikelnummer: "RB7321", menge: 10 }],
      { erwarteterBetrag: 174, probelauf: true }
    )
    expect(r).toEqual({ status: "probelauf", gesamt: 174 })
    expect(shop.aufrufe.some((a) => a.query.includes("placeOrder"))).toBe(false)
    expect(shop.items).toEqual([])
  })

  it("bestellt, wenn der Betrag stimmt", async () => {
    const shop = hemagShop()
    const r = await new HemagnovaAdapter(hemagKonfig, shop.fetchFn).bestellen(
      [{ artikelnummer: "RB7321", menge: 10 }],
      { erwarteterBetrag: 174, probelauf: false }
    )
    expect(r).toEqual({ status: "bestellt", bestellnummer: "90030099999", gesamt: 174 })
    expect(shop.platziert).toBe(true)
  })

  it("bestellt NICHT, wenn sich der Betrag geändert hat", async () => {
    const shop = hemagShop({ gesamt: 180 })
    await expect(
      new HemagnovaAdapter(hemagKonfig, shop.fetchFn).bestellen([{ artikelnummer: "RB7321", menge: 10 }], {
        erwarteterBetrag: 174,
        probelauf: false,
      })
    ).rejects.toThrow(/bestätigt CHF 174.00, jetzt CHF 180.00/)
    expect(shop.platziert).toBe(false)
    expect(shop.items).toEqual([])
  })

  it("leert den Warenkorb, wenn Hemag die Bestellung ablehnt", async () => {
    const shop = hemagShop({ placeOrderFehler: "Mindestbestellwert nicht erreicht" })
    await expect(
      new HemagnovaAdapter(hemagKonfig, shop.fetchFn).bestellen([{ artikelnummer: "RB7321", menge: 10 }], {
        erwarteterBetrag: 174,
        probelauf: false,
      })
    ).rejects.toThrow(/Mindestbestellwert/)
    expect(shop.items).toEqual([])
  })
})

// ─── Nachbau Knistermann (Shopware 6 Storefront) ──────────────────

const PID = "0123456789abcdef0123456789abcdef"

function knistermannShop(
  optionen: { vorhandene?: number; mengeAnpassen?: number; gesamt?: string; ohneFinish?: boolean } = {}
) {
  const aufrufe: Aufruf[] = []
  let eingeloggt = false
  let korb = new Map<string, number>()
  for (let i = 0; i < (optionen.vorhandene ?? 0); i++) korb.set(`fremd${i}`.padEnd(32, "0"), 1)
  let bestellt = false

  const html = (body: string, status = 200, header: Record<string, string> = {}) =>
    new Response(`<html><body>${body}</body></html>`, {
      status,
      headers: { "content-type": "text/html", ...header },
    })
  const weiter = (ziel: string, cookie?: string) =>
    new Response(null, {
      status: 302,
      headers: [["location", ziel], ...(cookie ? [["set-cookie", cookie] as [string, string]] : [])],
    })
  const kopf = () => (eingeloggt ? `<a href="/account/logout">Abmelden</a>` : "")

  const korbSeite = () =>
    html(
      kopf() +
        [...korb]
          .map(
            ([id, menge]) => `
      <div class="line-item">
        <form action="/checkout/line-item/change-quantity/${id}" method="post">
          <select name="quantity" class="form-select">
            <option value="1"${menge === 1 ? " selected" : ""}>1</option>
            <option value="${menge}" selected="selected">${menge}</option>
          </select>
        </form>
        <form action="/checkout/line-item/delete/${id}" method="post"><button>x</button></form>
      </div>`
          )
          .join("")
    )

  const fetchFn = (async (url: URL, init: RequestInit) => {
    const u = new URL(String(url))
    const header = init.headers as Record<string, string>
    const body = String(init.body ?? "")
    aufrufe.push({ methode: init.method ?? "GET", pfad: u.pathname + u.search, body, header })
    const angemeldet = (header.cookie ?? "").includes("session-=abc")
    const f = new URLSearchParams(body)

    if (u.pathname === "/account/login" && init.method === "GET") {
      return html(`<form action="/account/login" method="post"></form>`, 200, {
        "set-cookie": "session-=abc; path=/; HttpOnly",
      })
    }
    if (u.pathname === "/account/login" && init.method === "POST") {
      if (f.get("username") === "a@b.de" && f.get("password") === "richtig" && angemeldet) {
        eingeloggt = true
        return weiter("/account")
      }
      return weiter("/account/login?loginError=1")
    }
    if (!eingeloggt || !angemeldet) return weiter("/account/login?accessDenied=1")

    if (u.pathname === "/account") return html(kopf() + "<h1>Mein Konto</h1>")
    if (u.pathname === "/search") {
      return u.searchParams.get("search") === "PURIZE-098"
        ? weiter("/neuheiten/10430/purize-super-slim")
        : html(kopf() + "Keine Treffer")
    }
    if (u.pathname === "/neuheiten/10430/purize-super-slim") {
      return html(`${kopf()}
        <h1 class="product-detail-name" itemprop="name">PURIZE® Super Slim, 50er</h1>
        <meta itemprop="sku" content="PURIZE-098">
        <meta itemprop="price" content="4.45">
        <form action="/checkout/line-item/add" method="post">
          <input type="hidden" name="lineItems[${PID}][id]" value="${PID}">
        </form>`)
    }
    if (u.pathname === "/checkout/line-item/add") {
      const menge = Number(f.get(`lineItems[${PID}][quantity]`))
      korb.set(PID, optionen.mengeAnpassen ?? menge)
      return weiter("/checkout/cart")
    }
    if (u.pathname === "/checkout/cart") return korbSeite()
    if (u.pathname.startsWith("/checkout/line-item/delete/")) {
      korb.delete(u.pathname.split("/").pop()!)
      return weiter("/checkout/cart")
    }
    if (u.pathname === "/checkout/confirm") {
      const sub = (korb.get(PID) ?? 0) * 4.45
      return html(`${kopf()}
        <input type="radio" name="shippingMethodId" id="s1" checked><label for="s1">DHL Paket</label>
        <input type="radio" name="paymentMethodId" id="p1" checked><label for="p1">Vorkasse</label>
        <form id="confirmOrderForm" action="/checkout/order" method="post">
          <input type="hidden" name="customerComment" value="">
          <button id="confirmFormSubmit" type="submit">Zahlungspflichtig bestellen</button>
        </form>
        <input type="checkbox" required="required" id="tos" form="confirmOrderForm" name="tos">
        <dl>
          <dt>Zwischensumme</dt><dd>${sub.toFixed(2).replace(".", ",")}&nbsp;€*</dd>
          <dt>Versandkosten</dt><dd>12,90&nbsp;€*</dd>
          <dt class="checkout-aside-summary-label checkout-aside-summary-total">Gesamtsumme</dt>
          <dd class="checkout-aside-summary-value checkout-aside-summary-total">${
            optionen.gesamt ?? (sub + 12.9).toFixed(2).replace(".", ",")
          }&nbsp;€</dd>
        </dl>`)
    }
    if (u.pathname === "/checkout/order") {
      expect(f.get("tos")).toBe("on")
      bestellt = true
      korb = new Map()
      return weiter(optionen.ohneFinish ? "/checkout/confirm" : "/checkout/finish?orderId=xyz")
    }
    if (u.pathname === "/checkout/finish") {
      return html(`${kopf()}<p class="finish-ordernumber">Ihre Bestellnummer: 61335</p>`)
    }
    throw new Error(`unerwartet: ${init.method} ${u.pathname}`)
  }) as unknown as typeof fetch

  return {
    fetchFn,
    aufrufe,
    get korb() {
      return korb
    },
    get bestellt() {
      return bestellt
    },
  }
}

const kmKonfig = { url: "https://shop.knistermann.de", email: "a@b.de", passwort: "richtig" }

describe("KnistermannAdapter", () => {
  it("findet das Produkt über die Nummer, liest die Summen und leert danach", async () => {
    const shop = knistermannShop()
    const korb = await new KnistermannAdapter(kmKonfig, shop.fetchFn).vorbereiten([
      { artikelnummer: "PURIZE-098", menge: 20 },
    ])
    expect(korb).toMatchObject({
      waehrung: "EUR",
      zwischensumme: 89,
      versand: 12.9,
      gesamt: 101.9,
      versandart: "DHL Paket",
      zahlart: "Vorkasse",
    })
    expect(korb.positionen[0]).toMatchObject({ name: "PURIZE® Super Slim, 50er", stueckpreis: 4.45, zeilensumme: 89 })
    expect(shop.korb.size).toBe(0)
    expect(shop.bestellt).toBe(false)
    // Ehrliche Kennung und kein Passwort ausserhalb des Logins.
    expect(shop.aufrufe.every((a) => a.header["user-agent"].startsWith("jibbit-nachbestellung"))).toBe(true)
    expect(shop.aufrufe.filter((a) => a.body.includes("richtig"))).toHaveLength(1)
  })

  it("meldet falsche Zugangsdaten", async () => {
    const shop = knistermannShop()
    await expect(
      new KnistermannAdapter({ ...kmKonfig, passwort: "falsch" }, shop.fetchFn).vorbereiten([
        { artikelnummer: "PURIZE-098", menge: 1 },
      ])
    ).rejects.toThrow(/Login bei Knistermann fehlgeschlagen/)
  })

  it("fasst einen Warenkorb mit fremden Positionen nicht an", async () => {
    const shop = knistermannShop({ vorhandene: 1 })
    await expect(
      new KnistermannAdapter(kmKonfig, shop.fetchFn).vorbereiten([{ artikelnummer: "PURIZE-098", menge: 1 }])
    ).rejects.toThrow(/nicht leer \(1 Position/)
    expect(shop.korb.size).toBe(1)
  })

  it("unbekannte Artikelnummer", async () => {
    const shop = knistermannShop()
    await expect(
      new KnistermannAdapter(kmKonfig, shop.fetchFn).vorbereiten([{ artikelnummer: "GIBTS-NICHT", menge: 1 }])
    ).rejects.toThrow(/GIBTS-NICHT bei Knistermann nicht gefunden/)
  })

  it("bricht ab, wenn der Shop die Menge ändert — und räumt auf", async () => {
    const shop = knistermannShop({ mengeAnpassen: 7 })
    await expect(
      new KnistermannAdapter(kmKonfig, shop.fetchFn).vorbereiten([{ artikelnummer: "PURIZE-098", menge: 20 }])
    ).rejects.toThrow(/auf 7 geändert/)
    expect(shop.korb.size).toBe(0)
  })

  it("Probelauf schickt nichts ab", async () => {
    const shop = knistermannShop()
    const r = await new KnistermannAdapter(kmKonfig, shop.fetchFn).bestellen(
      [{ artikelnummer: "PURIZE-098", menge: 20 }],
      { erwarteterBetrag: 101.9, probelauf: true }
    )
    expect(r).toEqual({ status: "probelauf", gesamt: 101.9 })
    expect(shop.aufrufe.some((a) => a.pfad === "/checkout/order")).toBe(false)
    expect(shop.korb.size).toBe(0)
  })

  it("bestellt mit AGB-Häkchen und liest die Bestellnummer", async () => {
    const shop = knistermannShop()
    const r = await new KnistermannAdapter(kmKonfig, shop.fetchFn).bestellen(
      [{ artikelnummer: "PURIZE-098", menge: 20 }],
      { erwarteterBetrag: 101.9, probelauf: false }
    )
    expect(r).toEqual({ status: "bestellt", bestellnummer: "61335", gesamt: 101.9 })
    expect(shop.bestellt).toBe(true)
  })

  it("bestellt NICHT bei geändertem Betrag", async () => {
    const shop = knistermannShop({ gesamt: "120,00" })
    await expect(
      new KnistermannAdapter(kmKonfig, shop.fetchFn).bestellen([{ artikelnummer: "PURIZE-098", menge: 20 }], {
        erwarteterBetrag: 101.9,
        probelauf: false,
      })
    ).rejects.toThrow(/bestätigt EUR 101.90, jetzt EUR 120.00/)
    expect(shop.bestellt).toBe(false)
    expect(shop.korb.size).toBe(0)
  })

  it("unklarer Ausgang nach dem Absenden wird als «unklar» gemeldet", async () => {
    const shop = knistermannShop({ ohneFinish: true })
    const fehler = await new KnistermannAdapter(kmKonfig, shop.fetchFn)
      .bestellen([{ artikelnummer: "PURIZE-098", menge: 20 }], { erwarteterBetrag: 101.9, probelauf: false })
      .catch((e) => e)
    expect(fehler).toBeInstanceOf(NachbestellFehler)
    expect(fehler.unklar).toBe(true)
    expect(fehler.message).toMatch(/NICHT einfach erneut bestellen/)
  })
})

describe("Knistermann-Seitenleser", () => {
  it("summenAus liest deutsche Beträge über die Beschriftung", () => {
    expect(
      summenAus(`<dl><dt>Zwischensumme</dt><dd>1.234,50 €</dd><dt>Versandkosten</dt><dd>0,00 €</dd>
        <dt>Gesamtsumme</dt><dd>1.234,50 €</dd></dl>`)
    ).toEqual({ zwischensumme: 1234.5, versand: 0, gesamt: 1234.5 })
  })

  it("bestellfelder nimmt versteckte Felder und Pflicht-Checkboxen ausserhalb des Formulars", () => {
    const form = `<form id="confirmOrderForm" action="/checkout/order"><input type="hidden" name="a" value="1">
      <input type="checkbox" name="newsletter"></form>`
    const seite = `${form}<input type="checkbox" required form="confirmOrderForm" name="revocation">`
    expect(bestellfelder(form, seite)).toEqual([
      ["a", "1"],
      ["revocation", "on"],
      ["tos", "on"],
    ])
  })

  it("bestellnummerAus", () => {
    expect(bestellnummerAus("<p>Ihre Bestellnummer: <b>61335</b></p>")).toBe("61335")
    expect(bestellnummerAus("<p>Danke!</p>")).toBeNull()
  })
})

describe("Sitzung", () => {
  it("betrag versteht die üblichen Schreibweisen", () => {
    expect(betrag("1.234,56 €")).toBe(1234.56)
    expect(betrag("€ 4,45")).toBe(4.45)
    expect(betrag("CHF 89.00")).toBe(89)
    expect(betrag("1'234.50")).toBe(1234.5)
    expect(betrag("Gratis")).toBeNull()
  })

  it("folgt keiner Weiterleitung auf einen fremden Host", async () => {
    const fetchFn = (async () =>
      new Response(null, { status: 302, headers: { location: "https://boese.example/" } })) as any
    await expect(new Sitzung("https://shop.knistermann.de", fetchFn).get("/")).rejects.toThrow(/fremden Host/)
  })
})

// ─── Beleg, Grenzen, Protokoll ────────────────────────────────────

const ENV = { COOKIE_SECRET: "test-geheim" } as NodeJS.ProcessEnv

describe("Bestätigungs-Beleg", () => {
  const daten = {
    lieferant: "hemagnova" as const,
    positionen: [{ artikelnummer: "RB7321", menge: 10 }],
    gesamt: 174,
    waehrung: "CHF" as const,
  }

  it("prüft Signatur und Ablauf", () => {
    const t = stelleBelegAus(daten, ENV, 1_000)
    expect(pruefeBeleg(t, ENV, 2_000)).toMatchObject(daten)
    expect(() => pruefeBeleg(t, ENV, 1_000 + 16 * 60_000)).toThrow(/abgelaufen/)
    expect(() => pruefeBeleg(t, { COOKIE_SECRET: "anders" } as any, 2_000)).toThrow(/Ungültig/)
  })

  it("erkennt veränderte Mengen", () => {
    const [nutzlast, sig] = stelleBelegAus(daten, ENV).split(".")
    const geaendert = JSON.parse(Buffer.from(nutzlast, "base64url").toString())
    geaendert.positionen[0].menge = 1000
    const falsch = `${Buffer.from(JSON.stringify(geaendert)).toString("base64url")}.${sig}`
    expect(() => pruefeBeleg(falsch, ENV)).toThrow(/Ungültig/)
  })
})

describe("Dienst", () => {
  beforeEach(() => _zuruecksetzen())

  const umgebung = (extra: Record<string, string> = {}) => {
    const shop = hemagShop()
    return {
      shop,
      u: {
        env: {
          ...ENV,
          HEMAGNOVA_EMAIL: "a@b.ch",
          HEMAGNOVA_PASSWORT: "richtig",
          ...extra,
        } as NodeJS.ProcessEnv,
        fetchFn: shop.fetchFn,
        protokollDatei: join(mkdtempSync(join(tmpdir(), "nachbestellung-")), "protokoll.jsonl"),
      },
    }
  }

  it("Standard ist Probelauf; ein Beleg gilt nur einmal; alles steht im Protokoll", async () => {
    const { u, shop } = umgebung()
    const v = await vorschau({ lieferant: "hemagnova", positionen: [{ artikelnummer: "RB7321", menge: 10 }] }, u)
    expect(v.modus).toBe("probelauf")
    expect(v.beleg).toBeTruthy()

    const r = await bestellen({ beleg: v.beleg!, benutzer: "user_1" }, u)
    expect(r).toMatchObject({ status: "probelauf", bestellnummer: null })
    expect(shop.platziert).toBe(false)

    await expect(bestellen({ beleg: v.beleg! }, u)).rejects.toThrow(/bereits verwendet/)
    _zuruecksetzen() // auch nach einem Neustart (Speicher leer) bleibt er verbraucht
    await expect(bestellen({ beleg: v.beleg! }, u)).rejects.toThrow(/bereits verwendet/)

    const protokoll = await leseProtokoll({}, u.protokollDatei)
    expect(protokoll).toHaveLength(1)
    expect(protokoll[0]).toMatchObject({ status: "probelauf", benutzer: "user_1", gesamt: 174 })
    expect(readFileSync(u.protokollDatei, "utf8")).not.toContain("richtig")
  })

  it("live bestellt wirklich", async () => {
    const { u, shop } = umgebung({ NACHBESTELLUNG_MODUS: "live" })
    const v = await vorschau({ lieferant: "hemagnova", positionen: [{ artikelnummer: "RB7321", menge: 10 }] }, u)
    const r = await bestellen({ beleg: v.beleg! }, u)
    expect(r).toMatchObject({ status: "bestellt", bestellnummer: "90030099999" })
    expect(shop.platziert).toBe(true)
  })

  it("über dem Höchstbetrag gibt es keinen Beleg", async () => {
    const { u } = umgebung({ NACHBESTELLUNG_MAX_BETRAG: "100" })
    const v = await vorschau({ lieferant: "hemagnova", positionen: [{ artikelnummer: "RB7321", menge: 10 }] }, u)
    expect(v.beleg).toBeNull()
    expect(v.sperrgrund).toMatch(/über der Obergrenze/)
  })

  it("Höchstmenge und fehlende Zugangsdaten", async () => {
    const { u } = umgebung({ NACHBESTELLUNG_MAX_MENGE: "50" })
    await expect(
      vorschau({ lieferant: "hemagnova", positionen: [{ artikelnummer: "RB7321", menge: 500 }] }, u)
    ).rejects.toThrow(/Obergrenze von 50/)
    await expect(
      vorschau({ lieferant: "knistermann", positionen: [{ artikelnummer: "X", menge: 1 }] }, u)
    ).rejects.toThrow(/keine Zugangsdaten/)
  })

  it("leseKonfig: nur «live» schaltet scharf", () => {
    expect(leseKonfig({}).modus).toBe("probelauf")
    expect(leseKonfig({ NACHBESTELLUNG_MODUS: "LIVE" } as any).modus).toBe("live")
    expect(leseKonfig({ NACHBESTELLUNG_MODUS: "ja" } as any).modus).toBe("probelauf")
  })
})

describe("erkenneLieferant", () => {
  it("am Host oder am Namen", () => {
    expect(erkenneLieferant({ name: "Grosshandel", url: "https://shop.hemagnova.ch/de/x.html" })).toBe("hemagnova")
    expect(erkenneLieferant({ name: "Knistermann GmbH", url: null })).toBe("knistermann")
    expect(erkenneLieferant({ name: "Sunvi", url: "https://sunvi.ch" })).toBeNull()
  })

  it("nur mit Artikelnummer nachbestellbar", () => {
    expect(
      nachbestellbareEintraege([
        { name: "Hemag Nova", url: null, artikelnummer: "RB7321", land: "CH" },
        { name: "Knistermann", url: null, artikelnummer: null, land: "DE" },
      ])
    ).toEqual([{ lieferant: "hemagnova", name: "Hemag Nova", artikelnummer: "RB7321" }])
  })
})
