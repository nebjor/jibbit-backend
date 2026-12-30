/**
 * Adapter Hemag Nova (shop.hemagnova.ch) — Magento 2, über die offizielle
 * GraphQL-Schnittstelle des Shops (/graphql). Kein Ausfüllen von Webseiten:
 * Login per generateCustomerToken, Warenkorb per customerCart, Bestellung per
 * placeOrder — dieselben Bausteine, die Magentos eigene Apps verwenden.
 *
 * Geprüft am 19.12.2026 per Introspection (öffentlich): Cart.itemsV2,
 * PlaceOrderOutput { orderV2, errors }, RemoveItemFromCartInput.cart_item_uid,
 * recaptchaV3Config.is_enabled = false (kein Captcha vor der API).
 *
 * Versand- und Zahlart: Magento verlangt beide vor placeOrder. Gibt es nur
 * EINE Möglichkeit, wird sie genommen; sonst muss sie konfiguriert sein
 * (HEMAGNOVA_VERSANDART = "carrier_code/method_code", HEMAGNOVA_ZAHLART =
 * Code). Ohne Konfiguration nennt die Fehlermeldung die verfügbaren Werte —
 * der erste Probelauf zeigt also, was einzutragen ist.
 */
import { FetchFn, Sitzung } from "./sitzung"
import {
  Bestellergebnis,
  gleicherBetrag,
  LieferantenAdapter,
  NachbestellFehler,
  Position,
  Warenkorb,
  WarenkorbPosition,
} from "./typen"

export type HemagnovaKonfig = {
  url: string
  email: string
  passwort: string
  /** "carrier_code/method_code"; leer = die einzige verfügbare. */
  versandart?: string
  /** Zahlart-Code; leer = die einzige verfügbare. */
  zahlart?: string
}

type GqlAntwort<T> = { data?: T; errors?: { message: string }[] }

type CartItem = {
  uid: string
  quantity: number
  product: { sku: string; name: string }
  prices: { price: { value: number } | null; row_total: { value: number } | null } | null
}

type Cart = {
  id: string
  itemsV2: { total_count: number; items: CartItem[] }
}

const CART_FELDER = `
  id
  itemsV2 { total_count items { uid quantity product { sku name }
    prices { price { value } row_total { value } } } }
`

export class HemagnovaAdapter implements LieferantenAdapter {
  readonly id = "hemagnova" as const
  readonly name = "Hemag Nova"
  readonly waehrung = "CHF" as const

  constructor(
    private readonly konfig: HemagnovaKonfig,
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
    await this.ablauf(positionen, async (korb, gql) => {
      if (!gleicherBetrag(korb.gesamt, optionen.erwarteterBetrag)) {
        throw new NachbestellFehler(
          `Der Betrag bei Hemag Nova hat sich geändert: bestätigt CHF ` +
            `${optionen.erwarteterBetrag.toFixed(2)}, jetzt CHF ${korb.gesamt.toFixed(2)}. ` +
            `Nichts bestellt — bitte neu prüfen.`
        )
      }
      if (optionen.probelauf) {
        ergebnis = { status: "probelauf", gesamt: korb.gesamt }
        return false
      }
      const r = await gql<{
        placeOrder: { orderV2: { number: string } | null; errors: { message: string }[] | null }
      }>(
        `mutation($c:String!){ placeOrder(input:{cart_id:$c}){ orderV2{ number } errors{ message } } }`,
        { c: korb.cartId },
        true
      )
      const nummer = r.placeOrder?.orderV2?.number
      if (!nummer) {
        const fehler = (r.placeOrder?.errors ?? []).map((e) => e.message).join("; ")
        throw new NachbestellFehler(
          `Hemag Nova hat die Bestellung nicht angenommen${fehler ? `: ${fehler}` : ""}.`
        )
      }
      ergebnis = { status: "bestellt", bestellnummer: nummer, gesamt: korb.gesamt }
      return true
    })
    return ergebnis!
  }

  /**
   * Gemeinsamer Ablauf. `abschluss` entscheidet, ob die Bestellung
   * abgeschickt wurde (true) — sonst wird der Warenkorb wieder geleert.
   */
  private async ablauf(
    positionen: Position[],
    abschluss:
      | null
      | ((
          korb: Warenkorb & { cartId: string },
          gql: <T>(q: string, v?: Record<string, unknown>, absenden?: boolean) => Promise<T>
        ) => Promise<boolean>)
  ): Promise<Warenkorb> {
    const sitzung = new Sitzung(this.konfig.url, this.fetchFn)
    let token: string | null = null

    const gql = async <T>(
      query: string,
      variables: Record<string, unknown> = {},
      absenden = false
    ): Promise<T> => {
      let r: GqlAntwort<T>
      try {
        r = await sitzung.json<GqlAntwort<T>>(
          "/graphql",
          { query, variables },
          token ? { authorization: `Bearer ${token}` } : {}
        )
      } catch (e) {
        // Beim Absenden ist eine fehlende Antwort KEIN «nicht bestellt».
        throw new NachbestellFehler(
          absenden
            ? `Keine eindeutige Antwort von Hemag Nova beim Absenden (${(e as Error).message}). ` +
                `Bitte im Hemag-Konto unter «Meine Bestellungen» prüfen, ob die Bestellung angekommen ist.`
            : `Hemag Nova nicht erreichbar: ${(e as Error).message}`,
          absenden
        )
      }
      if (r.errors?.length) {
        throw new NachbestellFehler(
          `Hemag Nova meldet: ${r.errors.map((e) => e.message).join("; ")}`,
          false
        )
      }
      return r.data as T
    }

    // 1. Login
    try {
      const login = await gql<{ generateCustomerToken: { token: string } }>(
        `mutation($e:String!,$p:String!){ generateCustomerToken(email:$e,password:$p){ token } }`,
        { e: this.konfig.email, p: this.konfig.passwort }
      )
      token = login.generateCustomerToken.token
    } catch (e) {
      throw new NachbestellFehler(
        `Login bei Hemag Nova fehlgeschlagen — Zugangsdaten (HEMAGNOVA_EMAIL/HEMAGNOVA_PASSWORT) prüfen. ` +
          `(${(e as Error).message})`
      )
    }

    let cartId: string | null = null
    let gefuellt = false
    let abgeschickt = false
    try {
      // 2. Warenkorb muss leer sein
      const start = await gql<{ customerCart: Cart }>(`{ customerCart { ${CART_FELDER} } }`)
      cartId = start.customerCart.id
      if (start.customerCart.itemsV2.total_count > 0) {
        throw new NachbestellFehler(
          `Der Warenkorb bei Hemag Nova ist nicht leer ` +
            `(${start.customerCart.itemsV2.total_count} Artikel). Bitte zuerst im Hemag-Shop ` +
            `bestellen oder leeren — fremde Positionen werden hier nie angefasst.`
        )
      }

      // 3. Positionen hineinlegen
      gefuellt = true
      const add = await gql<{
        addProductsToCart: { cart: Cart; user_errors: { message: string }[] }
      }>(
        `mutation($c:String!,$i:[CartItemInput!]!){ addProductsToCart(cartId:$c,cartItems:$i){
           cart { ${CART_FELDER} } user_errors { message } } }`,
        {
          c: cartId,
          i: positionen.map((p) => ({ sku: p.artikelnummer, quantity: p.menge })),
        }
      )
      if (add.addProductsToCart.user_errors?.length) {
        throw new NachbestellFehler(
          `Hemag Nova lehnt ab: ${add.addProductsToCart.user_errors.map((e) => e.message).join("; ")}`
        )
      }
      pruefePositionen(positionen, add.addProductsToCart.cart.itemsV2.items)

      // 4. Adressen: die Standardadressen des Kundenkontos
      const kunde = await gql<{
        customer: { addresses: { id: number; default_shipping: boolean; default_billing: boolean }[] }
      }>(`{ customer { addresses { id default_shipping default_billing } } }`)
      const adressen = kunde.customer.addresses ?? []
      const lieferadresse = adressen.find((a) => a.default_shipping) ?? adressen[0]
      const rechnungsadresse = adressen.find((a) => a.default_billing) ?? lieferadresse
      if (!lieferadresse) {
        throw new NachbestellFehler(
          "Im Hemag-Konto ist keine Adresse hinterlegt — bitte im Hemag-Shop eine Standard-Lieferadresse setzen."
        )
      }
      await gql(
        `mutation($c:String!,$a:Int!){ setShippingAddressesOnCart(input:{cart_id:$c,
           shipping_addresses:[{customer_address_id:$a}]}){ cart { id } } }`,
        { c: cartId, a: lieferadresse.id }
      )
      await gql(
        `mutation($c:String!,$a:Int!){ setBillingAddressOnCart(input:{cart_id:$c,
           billing_address:{customer_address_id:$a}}){ cart { id } } }`,
        { c: cartId, a: rechnungsadresse!.id }
      )

      // 5. Versandart
      const optionen = await gql<{
        customerCart: {
          shipping_addresses: {
            available_shipping_methods: {
              carrier_code: string
              method_code: string
              carrier_title: string
              method_title: string
              available: boolean
            }[]
          }[]
          available_payment_methods: { code: string; title: string }[]
        }
      }>(`{ customerCart { shipping_addresses { available_shipping_methods {
            carrier_code method_code carrier_title method_title available } }
          available_payment_methods { code title } } }`)
      const versandarten = (
        optionen.customerCart.shipping_addresses[0]?.available_shipping_methods ?? []
      ).filter((m) => m.available)
      const versand = waehle(
        versandarten,
        this.konfig.versandart,
        (m) => `${m.carrier_code}/${m.method_code}`,
        (m) => `${m.carrier_title} – ${m.method_title}`,
        "Versandart",
        "HEMAGNOVA_VERSANDART"
      )
      await gql(
        `mutation($c:String!,$cc:String!,$mc:String!){ setShippingMethodsOnCart(input:{cart_id:$c,
           shipping_methods:[{carrier_code:$cc,method_code:$mc}]}){ cart { id } } }`,
        { c: cartId, cc: versand.carrier_code, mc: versand.method_code }
      )

      // 6. Zahlart
      const zahlart = waehle(
        optionen.customerCart.available_payment_methods ?? [],
        this.konfig.zahlart,
        (m) => m.code,
        (m) => m.title,
        "Zahlart",
        "HEMAGNOVA_ZAHLART"
      )
      await gql(
        `mutation($c:String!,$z:String!){ setPaymentMethodOnCart(input:{cart_id:$c,
           payment_method:{code:$z}}){ cart { id } } }`,
        { c: cartId, z: zahlart.code }
      )

      // 7. Beträge lesen
      const fertig = await gql<{
        customerCart: Cart & {
          prices: {
            grand_total: { value: number } | null
            subtotal_excluding_tax: { value: number } | null
          }
          shipping_addresses: { selected_shipping_method: { amount: { value: number } } | null }[]
        }
      }>(`{ customerCart { ${CART_FELDER}
            prices { grand_total { value } subtotal_excluding_tax { value } }
            shipping_addresses { selected_shipping_method { amount { value } } } } }`)
      const c = fertig.customerCart
      pruefePositionen(positionen, c.itemsV2.items)
      const gesamt = c.prices.grand_total?.value
      if (typeof gesamt !== "number") {
        throw new NachbestellFehler("Hemag Nova liefert keinen Gesamtbetrag — nichts bestellt.")
      }
      const korb: Warenkorb & { cartId: string } = {
        cartId: cartId!,
        lieferant: this.id,
        waehrung: this.waehrung,
        positionen: positionen.map((p) => zeile(p, c.itemsV2.items)),
        zwischensumme: c.prices.subtotal_excluding_tax?.value ?? null,
        versand: c.shipping_addresses[0]?.selected_shipping_method?.amount.value ?? null,
        gesamt,
        versandart: `${versand.carrier_title} – ${versand.method_title}`,
        zahlart: zahlart.title,
        hinweise: [],
      }

      if (abschluss) {
        abgeschickt = await abschluss(korb, gql)
      }
      const { cartId: _, ...warenkorb } = korb
      return warenkorb
    } finally {
      if (gefuellt && !abgeschickt && cartId) {
        await this.leeren(gql).catch(() => undefined)
      }
      if (token) {
        await gql(`mutation{ revokeCustomerToken{ result } }`).catch(() => undefined)
      }
    }
  }

  /** Alles wieder herausnehmen, was dieser Ablauf hineingelegt hat. */
  private async leeren(
    gql: <T>(q: string, v?: Record<string, unknown>) => Promise<T>
  ): Promise<void> {
    const r = await gql<{ customerCart: Cart }>(`{ customerCart { ${CART_FELDER} } }`)
    for (const item of r.customerCart.itemsV2.items) {
      await gql(
        `mutation($c:String!,$u:ID!){ removeItemFromCart(input:{cart_id:$c,cart_item_uid:$u}){ cart { id } } }`,
        { c: r.customerCart.id, u: item.uid }
      )
    }
  }
}

/**
 * Magento passt Mengen still an (Mindestmenge, Mengenschritte, Lager). Der
 * Betreiber bestätigt eine Menge — liegt etwas anderes im Korb, wird
 * abgebrochen statt eine andere Menge zu bestellen.
 */
function pruefePositionen(positionen: Position[], items: CartItem[]) {
  for (const p of positionen) {
    const item = items.find((i) => i.product.sku.toLowerCase() === p.artikelnummer.toLowerCase())
    if (!item) {
      throw new NachbestellFehler(
        `Artikel ${p.artikelnummer} ist nach dem Hinzufügen nicht im Hemag-Warenkorb — ` +
          `Artikelnummer prüfen.`
      )
    }
    if (item.quantity !== p.menge) {
      throw new NachbestellFehler(
        `Hemag Nova hat die Menge für ${p.artikelnummer} auf ${item.quantity} geändert ` +
          `(gewünscht ${p.menge}) — vermutlich Mindestmenge/Mengenschritt. Nichts bestellt.`
      )
    }
  }
}

function zeile(p: Position, items: CartItem[]): WarenkorbPosition {
  const item = items.find((i) => i.product.sku.toLowerCase() === p.artikelnummer.toLowerCase())
  return {
    ...p,
    name: item?.product.name ?? p.artikelnummer,
    stueckpreis: item?.prices?.price?.value ?? null,
    zeilensumme: item?.prices?.row_total?.value ?? null,
  }
}

/** Konfigurierte Option wählen — oder die einzige; sonst klarer Fehler mit allen Codes. */
function waehle<T>(
  optionen: T[],
  gewuenscht: string | undefined,
  code: (o: T) => string,
  titel: (o: T) => string,
  was: string,
  envName: string
): T {
  const liste = () => optionen.map((o) => `«${code(o)}» (${titel(o)})`).join(", ")
  if (gewuenscht?.trim()) {
    const treffer = optionen.find((o) => code(o) === gewuenscht.trim())
    if (!treffer) {
      throw new NachbestellFehler(
        `${was} «${gewuenscht}» (${envName}) bietet Hemag Nova nicht an. Verfügbar: ${liste() || "keine"}.`
      )
    }
    return treffer
  }
  if (optionen.length === 1) {
    return optionen[0]
  }
  throw new NachbestellFehler(
    optionen.length
      ? `Hemag Nova bietet mehrere ${was}en an — bitte ${envName} setzen. Verfügbar: ${liste()}.`
      : `Hemag Nova bietet keine ${was} an — nichts bestellt.`
  )
}
