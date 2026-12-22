/**
 * Fehlende Werte fallen auf die jibbit-Werte zurück; mit SHOP_STRICT=true sind sie ein Fehler.
 * Gelesen wird bei jedem Aufruf, damit Tests die Umgebung setzen können. Siehe docs/shop-config.md.
 */

import { publicUrl } from "./public-urls"

export type ShopEnv = Record<string, string | undefined>

export interface ShopConfig {
  storeName: string
  /** Ohne abschliessenden Schrägstrich. */
  storeUrl: string
  contactEmail: string
  orderNotificationTo: string[]
  /** Leer = der Shop bietet keine Abholung an. */
  pickupAddressLines: string[]
  pickupHours: string
  /** Name unter «Liebe Grüsse». */
  mailSignature: string
  /** Leer = keine Zeile. */
  vatNote: string
  /** Die Liste wird per Titel gesucht! */
  priceListTitle: string
  /** Header, in dem die Storefront die Besucher-IP mitgibt. */
  clientIpHeader: string
}

/** Wird immer zusätzlich akzeptiert. */
export const LEGACY_CLIENT_IP_HEADER = "x-jibbit-client-ip"
export const DEFAULT_CLIENT_IP_HEADER = "x-client-ip"

export const JIBBIT_DEFAULTS = {
  storeName: "jibbit",
  contactEmail: "info@jibbit.ch",
  orderNotificationTo: "joris@jibbit.ch",
  pickupAddress: "jibbit.ch (Neber Import)|Unterwegli 1|8404 Winterthur",
  pickupHours: "Mo–Fr 09:00–17:00",
  mailSignature: "Joris",
  vatNote: "keine MWST ausgewiesen (nicht mehrwertsteuerpflichtig)",
  priceListTitle: "Aktionspreise jibbit.ch",
} as const

export class ShopConfigError extends Error {
  constructor(readonly missing: string[]) {
    super(
      `Shop-Konfiguration unvollständig (SHOP_STRICT=true): ${missing.join(", ")} fehlt. ` +
        `Siehe docs/shop-config.md.`
    )
    this.name = "ShopConfigError"
  }
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function list(value: string | undefined, separator: string): string[] {
  return (value ?? "")
    .split(separator)
    .map((part) => part.trim())
    .filter(Boolean)
}

function isTrue(value: string | undefined): boolean {
  return ["1", "true", "yes"].includes((value ?? "").trim().toLowerCase())
}

export function isStrict(env: ShopEnv = process.env): boolean {
  return isTrue(env.SHOP_STRICT)
}

export function loadShopConfig(env: ShopEnv = process.env): ShopConfig {
  const strict = isStrict(env)
  const fallback = <K extends keyof typeof JIBBIT_DEFAULTS>(key: K): string | undefined =>
    strict ? undefined : JIBBIT_DEFAULTS[key]

  const storeName = clean(env.STORE_NAME) ?? fallback("storeName")
  const storeUrl = clean(env.STORE_URL)
  const contactEmail = clean(env.SHOP_CONTACT_EMAIL) ?? fallback("contactEmail")
  const recipients = list(env.ORDER_NOTIFICATION_TO, ",")
  const pickupRaw = clean(env.SHOP_PICKUP_ADDRESS) ?? fallback("pickupAddress")
  const pickupHours = clean(env.SHOP_PICKUP_HOURS) ?? fallback("pickupHours") ?? ""
  // Leerer String ist ein gültiger Wert: «kein MWST-Hinweis».
  const vatNote = env.SHOP_VAT_NOTE !== undefined ? env.SHOP_VAT_NOTE.trim() : (fallback("vatNote") ?? "")

  if (strict) {
    const missing: string[] = []
    if (!storeName) missing.push("STORE_NAME")
    if (!storeUrl) missing.push("STORE_URL")
    if (!contactEmail) missing.push("SHOP_CONTACT_EMAIL")
    if (!recipients.length) missing.push("ORDER_NOTIFICATION_TO")
    if (missing.length) throw new ShopConfigError(missing)
  }

  const name = storeName as string
  return {
    storeName: name,
    storeUrl: publicUrl("STORE_URL", { STORE_URL: storeUrl }),
    contactEmail: contactEmail as string,
    orderNotificationTo: recipients.length ? recipients : [JIBBIT_DEFAULTS.orderNotificationTo],
    pickupAddressLines: list(pickupRaw, "|"),
    pickupHours,
    mailSignature: clean(env.SHOP_MAIL_SIGNATURE) ?? fallback("mailSignature") ?? name,
    vatNote,
    priceListTitle: clean(env.SHOP_PRICE_LIST_TITLE) ?? (strict ? `Aktionspreise ${name}` : JIBBIT_DEFAULTS.priceListTitle),
    clientIpHeader: (clean(env.CLIENT_IP_HEADER) ?? DEFAULT_CLIENT_IP_HEADER).toLowerCase(),
  }
}

export function getShopConfig(): ShopConfig {
  return loadShopConfig(process.env)
}
