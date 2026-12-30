/**
 * Adapter Knistermann (shop.knistermann.de) — Shopware 6.
 *
 * Knistermanns Store-API braucht einen Zugriffsschlüssel, den der Shop nicht
 * herausgibt. Deshalb läuft der Adapter über die normalen Shop-Seiten — mit
 * Shopwares FESTEN Storefront-Routen, nicht mit Klicks auf Knöpfe:
 *
 *   POST /account/login                    username, password
 *   GET  /search?search=<Produktnummer>    → Produktseite (Kaufformular)
 *   POST /checkout/line-item/add           lineItems[<id>][…]
 *   GET  /checkout/cart                    Positionen (…/line-item/delete/<id>)
 *   GET  /checkout/confirm                 Bestellformular + Summen
 *   POST /checkout/order                   → /checkout/finish?orderId=…
 *   POST /checkout/line-item/delete/<id>   Warenkorb wieder leeren
 *
 * Geprüft am 19.12.2026 (öffentlich, ohne Login): Login-Formular
 * action="/account/login" mit username/password, kein CSRF-Feld
 * (Shopware ≥ 6.5); /store-api/ vorhanden. Katalog, Warenkorb und Kasse sind
 * nur eingeloggt sichtbar — diese Teile sind nach Shopware-Standard gebaut
 * und MÜSSEN mit dem ersten Probelauf bestätigt werden (docs/nachbestellung.md).
 *
 * Wo eine erwartete Stelle fehlt, bricht der Adapter mit einer Meldung ab.
 * Er rät nie, und er schickt nie ein Formular ab, das er nicht erkannt hat.
 */
import {
  attribut,
  betrag,
  entities,
  FetchFn,
  formular,
  formularAdressen,
  htmlText,
  itemprop,
  Sitzung,
} from "./sitzung"
import {
  Bestellergebnis,
  gleicherBetrag,
  LieferantenAdapter,
  NachbestellFehler,
  Position,
  Warenkorb,
  WarenkorbPosition,
} from "./typen"

export type KnistermannKonfig = {
  url: string
  email: string
  passwort: string
}

type Produkt = {
  id: string
  artikelnummer: string
  name: string
  preis: number | null
  /** Pfad der Produktseite — fürs Protokoll. */
  pfad: string
}

const LOESCH_PFAD = "/checkout/line-item/delete/"

export class KnistermannAdapter implements LieferantenAdapter {
  readonly id = "knistermann" as const
  readonly name = "Knistermann"
  readonly waehrung = "EUR" as const

  constructor(
    private readonly konfig: KnistermannKonfig,
    private readonly fetchFn: FetchFn = fetch
  ) {}

  vorbereiten(positionen: Position[]): Promise<Warenkorb> {
    return this.ablauf(positionen, null)
  }

  async bestellen(
    positionen: Position[],
    optionen: { erwarteterBetrag: number; probelauf: boolean }
  ): Promise<Bestellergebnis> {
    let ergebnis: Bestellergebnis | null = null
    await this.ablauf(positionen, async (korb, sitzung, bestellformular) => {
      if (!gleicherBetrag(korb.gesamt, optionen.erwarteterBetrag)) {
        throw new NachbestellFehler(
          `Der Betrag bei Knistermann hat sich geändert: bestätigt EUR ` +
            `${optionen.erwarteterBetrag.toFixed(2)}, jetzt EUR ${korb.gesamt.toFixed(2)}. ` +
            `Nichts bestellt — bitte neu prüfen.`
        )
      }
      if (optionen.probelauf) {
        ergebnis = { status: "probelauf", gesamt: korb.gesamt }
        return false
      }

      let antwort
      try {
        antwort = await sitzung.post("/checkout/order", bestellformular)
      } catch (e) {
        throw new NachbestellFehler(
          `Keine Antwort von Knistermann beim Absenden (${(e as Error).message}). ` +
            `Bitte im Knistermann-Konto unter «Bestellungen» prüfen, ob die Bestellung angekommen ist.`,
          true
        )
      }
      if (!new URL(antwort.url).pathname.startsWith("/checkout/finish")) {
        // Abgeschickt, aber nicht auf der Danke-Seite gelandet: Zustand unklar.
        throw new NachbestellFehler(
          `Knistermann hat nach dem Absenden nicht die Bestätigungsseite gezeigt ` +
            `(${new URL(antwort.url).pathname}). Bitte im Knistermann-Konto prüfen, ob die ` +
            `Bestellung angekommen ist — NICHT einfach erneut bestellen.`,
          true
        )
      }
      const nummer = bestellnummerAus(antwort.text)
      ergebnis = {
        status: "bestellt",
        // Die Danke-Seite IST die Bestätigung; fehlt nur die Nummer, ist die
        // Bestellung trotzdem durch.
        bestellnummer: nummer ?? "(Nummer nicht lesbar — siehe Bestätigungs-E-Mail)",
        gesamt: korb.gesamt,
      }
      return true
    })
    return ergebnis!
  }

  private async ablauf(
    positionen: Position[],
    abschluss:
      | null
      | ((korb: Warenkorb, sitzung: Sitzung, bestellformular: [string, string][]) => Promise<boolean>)
  ): Promise<Warenkorb> {
    const sitzung = new Sitzung(this.konfig.url, this.fetchFn)
    await this.login(sitzung)

    let gefuellt = false
    let abgeschickt = false
    try {
      // 1. Warenkorb muss leer sein
      const leer = await sitzung.get("/checkout/cart")
      const vorhanden = formularAdressen(leer.text, LOESCH_PFAD).length
      if (vorhanden > 0) {
        throw new NachbestellFehler(
          `Der Warenkorb bei Knistermann ist nicht leer (${vorhanden} Position(en)). Bitte zuerst ` +
            `im Knistermann-Shop bestellen oder leeren — fremde Positionen werden hier nie angefasst.`
        )
      }

      // 2. Produkte über die Produktnummer finden
      const produkte: Produkt[] = []
      for (const p of positionen) {
        produkte.push(await this.finde(sitzung, p.artikelnummer))
      }

      // 3. In den Warenkorb legen
      const felder: [string, string][] = [["redirectTo", "frontend.checkout.cart.page"]]
      positionen.forEach((p, i) => {
        const id = produkte[i].id
        felder.push(
          [`lineItems[${id}][id]`, id],
          [`lineItems[${id}][referencedId]`, id],
          [`lineItems[${id}][type]`, "product"],
          [`lineItems[${id}][quantity]`, String(p.menge)],
          [`lineItems[${id}][stackable]`, "1"],
          [`lineItems[${id}][removable]`, "1"]
        )
      })
      gefuellt = true
      await sitzung.post("/checkout/line-item/add", felder)

      // 4. Warenkorb prüfen: jede Position da, mit genau der gewünschten Menge
      const korbSeite = await sitzung.get("/checkout/cart")
      const zeilen = positionen.map((p, i) => korbZeile(korbSeite.text, produkte[i], p))

      // 5. Kasse: Bestellformular und Summen
      const kasse = await sitzung.get("/checkout/confirm")
      if (!new URL(kasse.url).pathname.startsWith("/checkout/confirm")) {
        throw new NachbestellFehler(
          `Knistermann leitet von der Kasse weg (${new URL(kasse.url).pathname}) — ` +
            `vermutlich Mindestbestellwert oder ein Problem im Warenkorb. Nichts bestellt.`
        )
      }
      const form = formular(kasse.text, "/checkout/order")
      if (!form) {
        throw new NachbestellFehler(
          "Auf Knistermanns Kassen-Seite fehlt das Bestellformular — die Seite hat sich " +
            "verändert. Nichts bestellt; der Adapter muss angepasst werden."
        )
      }
      const hinweise = meldungen(kasse.text)
      if (/<button\b[^>]*id="confirmFormSubmit"[^>]*\bdisabled\b/i.test(kasse.text)) {
        throw new NachbestellFehler(
          `Knistermann lässt die Bestellung nicht zu${hinweise.length ? `: ${hinweise.join(" ")}` : ""}.`
        )
      }
      const summen = summenAus(kasse.text)
      if (summen.gesamt === null) {
        throw new NachbestellFehler(
          "Den Gesamtbetrag auf Knistermanns Kassen-Seite kann der Adapter nicht lesen — " +
            "nichts bestellt; der Adapter muss angepasst werden."
        )
      }

      const korb: Warenkorb = {
        lieferant: this.id,
        waehrung: this.waehrung,
        positionen: zeilen,
        zwischensumme: summen.zwischensumme,
        versand: summen.versand,
        gesamt: summen.gesamt,
        versandart: gewaehlteOption(kasse.text, "shippingMethodId"),
        zahlart: gewaehlteOption(kasse.text, "paymentMethodId"),
        hinweise,
      }

      if (abschluss) {
        abgeschickt = await abschluss(korb, sitzung, bestellfelder(form, kasse.text))
      }
      return korb
    } finally {
      if (gefuellt && !abgeschickt) {
        await this.leeren(sitzung).catch(() => undefined)
      }
    }
  }

  private async login(sitzung: Sitzung) {
    let seite
    try {
      // Holt das Sitzungs-Cookie, bevor das Formular abgeschickt wird.
      await sitzung.get("/account/login")
      seite = await sitzung.post("/account/login", [
        ["username", this.konfig.email],
        ["password", this.konfig.passwort],
        ["redirectTo", "frontend.account.home.page"],
      ])
    } catch (e) {
      throw new NachbestellFehler(`Knistermann nicht erreichbar: ${(e as Error).message}`)
    }
    const pfad = new URL(seite.url).pathname
    if (pfad.startsWith("/account/login") || !/\/account\/logout/.test(seite.text)) {
      throw new NachbestellFehler(
        "Login bei Knistermann fehlgeschlagen — Zugangsdaten (KNISTERMANN_EMAIL/KNISTERMANN_PASSWORT) " +
          "prüfen. Verlangt der Shop inzwischen ein Captcha oder einen Zusatzcode, geht es nur noch von Hand."
      )
    }
  }

  /**
   * Produkt über die Produktnummer finden. Shopware leitet die Suche bei
   * einem exakten Treffer direkt auf die Produktseite; sonst werden die
   * ersten Treffer geöffnet, und es zählt nur die Seite, deren Produktnummer
   * GENAU übereinstimmt — ähnliche Nummern gelten nicht.
   */
  private async finde(sitzung: Sitzung, artikelnummer: string): Promise<Produkt> {
    const suche = await sitzung.get(`/search?search=${encodeURIComponent(artikelnummer)}`)
    const direkt = produktAusSeite(suche.text, new URL(suche.url).pathname)
    if (direkt && gleicheNummer(direkt.artikelnummer, artikelnummer)) {
      return direkt
    }
    const links = produktLinks(suche.text).slice(0, 5)
    for (const link of links) {
      const seite = await sitzung.get(link)
      const p = produktAusSeite(seite.text, new URL(seite.url).pathname)
      if (p && gleicheNummer(p.artikelnummer, artikelnummer)) {
        return p
      }
    }
    throw new NachbestellFehler(
      `Artikelnummer ${artikelnummer} bei Knistermann nicht gefunden — im Shop nachsehen, ` +
        `ob der Artikel noch geführt wird und die Nummer stimmt.`
    )
  }

  private async leeren(sitzung: Sitzung) {
    const korb = await sitzung.get("/checkout/cart")
    for (const pfad of formularAdressen(korb.text, LOESCH_PFAD)) {
      await sitzung.post(pfad, [["redirectTo", "frontend.checkout.cart.page"]])
    }
  }
}

// ─── Seiten lesen ─────────────────────────────────────────────────

function gleicheNummer(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

/** Produktseite → Produkt; null, wenn die Seite keine Produktseite ist. */
export function produktAusSeite(html: string, pfad: string): Produkt | null {
  const form = formular(html, "/checkout/line-item/add")
  const nummer = itemprop(html, "sku") ?? produktnummerText(html)
  if (!form || !nummer) {
    return null
  }
  const idFeld = form.match(/name="lineItems\[([0-9a-f]{32})\]\[id\]"/i)
  if (!idFeld) {
    return null
  }
  const name =
    html.match(/<h1\b[^>]*class="[^"]*product-detail-name[^"]*"[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ??
    itemprop(html, "name")
  return {
    id: idFeld[1].toLowerCase(),
    artikelnummer: nummer.trim(),
    name: name ? htmlText(name) : nummer,
    preis: betrag(itemprop(html, "price")),
    pfad,
  }
}

function produktnummerText(html: string): string | null {
  const m = html.match(/class="[^"]*product-detail-ordernumber"[^>]*>([\s\S]*?)</i)
  return m ? htmlText(m[1]) || null : null
}

/** Produktlinks aus einer Suchergebnis-Seite (Shopware: a.product-name). */
export function produktLinks(html: string): string[] {
  const links: string[] = []
  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const klasse = attribut(m[0], "class") ?? ""
    const href = attribut(m[0], "href")
    if (href && /\bproduct-name\b/.test(klasse)) {
      const pfad = new URL(href, "http://x").pathname
      if (!links.includes(pfad)) {
        links.push(pfad)
      }
    }
  }
  return links
}

/**
 * Die Warenkorb-Zeile eines Produkts lesen. Shopware legt Produkt-Positionen
 * mit der Produkt-ID als Positions-ID an — die Lösch- und Mengenformulare
 * tragen sie in der Adresse.
 */
export function korbZeile(html: string, produkt: Produkt, p: Position): WarenkorbPosition {
  if (!formularAdressen(html, `${LOESCH_PFAD}${produkt.id}`).length) {
    throw new NachbestellFehler(
      `Artikel ${p.artikelnummer} ist nach dem Hinzufügen nicht im Knistermann-Warenkorb ` +
        `(ausverkauft oder nicht bestellbar?). Nichts bestellt.`
    )
  }
  const mengenForm = formular(html, `/checkout/line-item/change-quantity/${produkt.id}`)
  const menge = mengenForm ? mengeAus(mengenForm) : null
  if (menge === null) {
    throw new NachbestellFehler(
      `Die Menge von ${p.artikelnummer} im Knistermann-Warenkorb ist nicht lesbar — nichts bestellt.`
    )
  }
  if (menge !== p.menge) {
    throw new NachbestellFehler(
      `Knistermann hat die Menge für ${p.artikelnummer} auf ${menge} geändert (gewünscht ${p.menge}) — ` +
        `vermutlich Lagerbestand, Mindestmenge oder Staffelung. Nichts bestellt.`
    )
  }
  return {
    ...p,
    name: produkt.name,
    stueckpreis: produkt.preis,
    zeilensumme: produkt.preis !== null ? Math.round(produkt.preis * p.menge * 100) / 100 : null,
  }
}

function mengeAus(form: string): number | null {
  const select = form.match(/<select\b[^>]*name="quantity"[^>]*>([\s\S]*?)<\/select>/i)
  if (select) {
    const gewaehlt = select[1].match(/<option\b[^>]*\bselected\b[^>]*>/i)
    const wert = gewaehlt ? attribut(gewaehlt[0], "value") : null
    return wert !== null ? Number(wert) : null
  }
  for (const m of form.matchAll(/<input\b[^>]*>/gi)) {
    if (attribut(m[0], "name") === "quantity") {
      const wert = Number(attribut(m[0], "value"))
      return Number.isFinite(wert) ? wert : null
    }
  }
  return null
}

/**
 * Summen der Kassen-Seite. Shopware zeigt sie als <dt>Beschriftung</dt>
 * <dd>Betrag</dd> in der Zusammenfassung; gesucht wird nach Beschriftung,
 * nicht nach Position.
 */
export function summenAus(html: string): {
  zwischensumme: number | null
  versand: number | null
  gesamt: number | null
} {
  const paare: [string, string][] = []
  for (const m of html.matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/gi)) {
    paare.push([htmlText(m[1]).toLowerCase(), htmlText(m[2])])
  }
  const finde = (re: RegExp) => {
    const paar = paare.find(([titel]) => re.test(titel))
    return paar ? betrag(paar[1]) : null
  }
  // Gesamtbetrag: bevorzugt die Zeile mit der Klasse «…-summary-total».
  const totalKlasse = html.match(
    /<dd\b[^>]*class="[^"]*checkout-aside-summary-total[^"]*"[^>]*>([\s\S]*?)<\/dd>/i
  )
  return {
    zwischensumme: finde(/zwischensumme/),
    versand: finde(/versand/),
    gesamt: totalKlasse ? betrag(htmlText(totalKlasse[1])) : finde(/gesamtsumme|gesamtbetrag/),
  }
}

/** Fehler- und Warnhinweise des Shops (Shopware: .alert-danger / .alert-warning). */
export function meldungen(html: string): string[] {
  const texte: string[] = []
  for (const m of html.matchAll(
    /<div\b[^>]*class="[^"]*\balert-(danger|warning)\b[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi
  )) {
    const t = htmlText(m[2])
    if (t && !texte.includes(t)) {
      texte.push(t)
    }
  }
  return texte
}

function gewaehlteOption(html: string, name: string): string | null {
  for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
    if (attribut(m[0], "name") === name && /\bchecked\b/i.test(m[0])) {
      const id = attribut(m[0], "id")
      const label = id
        ? html.match(new RegExp(`<label\\b[^>]*for="${id}"[^>]*>([\\s\\S]*?)</label>`, "i"))
        : null
      return label ? htmlText(label[1]) || null : null
    }
  }
  return null
}

/**
 * Felder des Bestellformulars: alle versteckten Felder, dazu jede
 * Pflicht-Checkbox (AGB «tos», ggf. Widerruf) als angehakt. Das Anhaken
 * entspricht der doppelten Bestätigung des Betreibers im Admin, die die AGB
 * des Lieferanten ausdrücklich nennt.
 */
export function bestellfelder(form: string, seite = ""): [string, string][] {
  const felder: [string, string][] = []
  let tos = false
  // Shopware setzt die AGB-Checkbox AUSSERHALB des <form> und verknüpft sie
  // per form="<id>" — solche Felder gehören dazu.
  const formId = attribut(form.match(/<form\b[^>]*>/i)?.[0] ?? "", "id")
  const innen = [...form.matchAll(/<input\b[^>]*>/gi)].map((m) => m[0])
  const aussen = formId
    ? [...seite.matchAll(/<input\b[^>]*>/gi)]
        .map((m) => m[0])
        .filter((tag) => attribut(tag, "form") === formId && !innen.includes(tag))
    : []
  for (const tag of [...innen, ...aussen]) {
    const typ = (attribut(tag, "type") ?? "text").toLowerCase()
    const name = attribut(tag, "name")
    if (!name) {
      continue
    }
    if (typ === "hidden") {
      felder.push([name, attribut(tag, "value") ?? ""])
    } else if (typ === "checkbox" && /\srequired\b/i.test(tag)) {
      felder.push([name, attribut(tag, "value") ?? "on"])
      tos ||= name === "tos"
    }
  }
  if (!tos) {
    // Ohne AGB-Feld nimmt Shopware keine Bestellung an (Standardname «tos»).
    felder.push(["tos", "on"])
  }
  return felder
}

/** Bestellnummer von der Danke-Seite («Ihre Bestellnummer: 61335»). */
export function bestellnummerAus(html: string): string | null {
  const text = htmlText(html)
  const m = text.match(/Bestell(?:nummer|-Nr\.?|nr\.?)\s*:?\s*#?\s*([A-Z0-9-]{3,})/i)
  return m ? entities(m[1]) : null
}
