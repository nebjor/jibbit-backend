import { getVariantAvailability, getTotalVariantAvailability } from "@medusajs/framework/utils"

import type { EmailContent } from "./notify"
import { adminUrl, escapeHtml } from "./email-format"
import { bereinige, formatZeit } from "./produktwunsch"
import { publicUrl } from "./public-urls"

/**
 * Anfrage für einen ausverkauften Artikel («Nachbestellung anfragen» auf der
 * Produktseite, wenn ALLE Varianten ausverkauft sind).
 *
 * Hier liegt alles ausser der Route selbst: Laden und Prüfen des Artikels,
 * die Sperre gegen doppelte Anfragen und die Mail an den Betreiber.
 */

export const AUSVERKAUFT_ANFRAGE_TEMPLATE = "ausverkauft-anfrage"

const STUNDE = 60 * 60 * 1000
const TAG = 24 * STUNDE

/** Grenzen der Route, Begründung im Kopf von api/store/ausverkauft-anfrage/route.ts. */
export const AUSVERKAUFT_ANFRAGE_LIMITS = {
  proAdresse: { max: 5, windowMs: STUNDE },
  proEmail: { max: 5, windowMs: TAG },
  insgesamt: { max: 20, windowMs: STUNDE },
  duplikatMs: TAG,
} as const

// ---------------------------------------------------------------------------
// Artikel laden und prüfen
// ---------------------------------------------------------------------------

type Query = Parameters<typeof getVariantAvailability>[0]

export interface AnfrageVariante {
  id: string
  title: string
  sku: string | null
  ausverkauft: boolean
}

export interface AnfrageProdukt {
  id: string
  title: string
  handle: string
  variants: AnfrageVariante[]
}

interface VarianteRoh {
  id: string
  title?: string | null
  sku?: string | null
  manage_inventory?: boolean | null
  allow_backorder?: boolean | null
}

/**
 * Dieselbe Regel wie in der Storefront (lib/adapters.ts `inStock`):
 * vorrätig ist, was keine Bestandsführung hat, Nachbestellung erlaubt oder
 * im Verkaufskanal mehr als 0 Stück hat. Alles andere ist ausverkauft.
 */
export function istAusverkauft(v: VarianteRoh, verfuegbar: number | null | undefined): boolean {
  if (v.manage_inventory === false || v.allow_backorder === true) return false
  return !(typeof verfuegbar === "number" && verfuegbar > 0)
}

/**
 * Lädt einen veröffentlichten Artikel samt Bestand je Variante, so wie ihn
 * der Shop mit diesem Publishable Key sieht. `null`, wenn es ihn nicht gibt,
 * er nicht veröffentlicht ist oder nicht im Verkaufskanal des Keys liegt.
 */
export async function ladeAnfrageProdukt(
  query: Query,
  productId: string,
  kanaele: readonly string[] = []
): Promise<AnfrageProdukt | null> {
  const { data } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "title",
      "handle",
      "status",
      "sales_channels.id",
      "variants.id",
      "variants.title",
      "variants.sku",
      "variants.manage_inventory",
      "variants.allow_backorder",
    ],
    filters: { id: productId },
  })
  const p = (data as Array<Record<string, any>>)[0]
  if (!p || p.status !== "published") return null

  const produktKanaele: string[] = (p.sales_channels ?? [])
    .map((s: { id?: string } | null) => s?.id)
    .filter(Boolean)
  // Mit Kanälen am Key: der Artikel muss in einem davon liegen, sonst sieht
  // der Shop ihn gar nicht.
  const kanal = kanaele.length ? kanaele.find((k) => produktKanaele.includes(k)) : undefined
  if (kanaele.length && !kanal) return null

  const roh: VarianteRoh[] = (p.variants ?? []).filter((v: VarianteRoh | null) => v?.id)
  const mitBestand = roh.filter((v) => v.manage_inventory !== false && v.allow_backorder !== true).map((v) => v.id)

  let bestand: Record<string, { availability: number | null }> = {}
  if (mitBestand.length) {
    bestand = kanal
      ? await getVariantAvailability(query, { variant_ids: mitBestand, sales_channel_id: kanal })
      : await getTotalVariantAvailability(query, { variant_ids: mitBestand })
  }

  return {
    id: p.id,
    title: p.title ?? "",
    handle: p.handle ?? "",
    variants: roh.map((v) => ({
      id: v.id,
      title: v.title ?? "",
      sku: v.sku ?? null,
      ausverkauft: istAusverkauft(v, bestand[v.id]?.availability),
    })),
  }
}

// ---------------------------------------------------------------------------
// Sperre gegen doppelte Anfragen
// ---------------------------------------------------------------------------

export interface DuplikatSperre {
  /** Wurde dieser Schlüssel im Zeitfenster schon gemerkt? */
  gesehen(key: string, now?: number): boolean
  /** Schlüssel merken — erst NACH einem erfolgreichen Versand aufrufen. */
  merken(key: string, now?: number): void
}

/**
 * «Diese Anfrage hatten wir schon» im Arbeitsspeicher. Anders als der Zähler
 * aus rate-limit.ts trennt sie Prüfen und Merken: ging die Mail nicht raus,
 * bleibt nichts gesperrt, und der zweite Versuch darf es noch einmal probieren.
 *
 * Gemerkt wird nur nach einem Versand, und den deckelt die Obergrenze für
 * alle — die Tabelle bleibt damit klein. Läuft sie trotzdem voll, wird ein
 * Schlüssel nicht gemerkt; die Zähler pro Adresse und insgesamt gelten weiter.
 */
export function createDuplikatSperre({ windowMs, maxKeys = 5_000 }: { windowMs: number; maxKeys?: number }): DuplikatSperre {
  const bis = new Map<string, number>()

  function prune(now: number) {
    for (const [key, ende] of bis) {
      if (ende <= now) bis.delete(key)
    }
  }

  return {
    gesehen(key, now = Date.now()) {
      const ende = bis.get(key)
      if (ende === undefined) return false
      if (ende <= now) {
        bis.delete(key)
        return false
      }
      return true
    },
    merken(key, now = Date.now()) {
      if (!bis.has(key) && bis.size >= maxKeys) prune(now)
      if (!bis.has(key) && bis.size >= maxKeys) return
      bis.set(key, now + windowMs)
    },
  }
}

// ---------------------------------------------------------------------------
// Mail an den Betreiber
// ---------------------------------------------------------------------------

export interface AnfrageMailInput {
  produkt: { id: string; title: string; handle: string }
  variante: { id: string; title: string; sku: string | null }
  /** Hat der Artikel mehr als eine Variante? Dann gehört sie in den Betreff. */
  mehrereVarianten: boolean
  menge: number
  /** Antwortadresse: aus dem Konto oder aus dem Formular. */
  email: string
  /** Gesetzt, wenn die Anfrage von einem angemeldeten Konto kommt. */
  kunde?: { id: string; name?: string }
}

type UrlEnv = Partial<Record<"STORE_URL" | "MEDUSA_BACKEND_URL", string>>

/** Ein Link, der nie wirft: lieber «–» in der Mail als gar keine Mail. */
function sicher(bau: () => string): string | undefined {
  try {
    return bau()
  } catch {
    return undefined
  }
}

export function ausverkauftAnfrageBetreff(input: AnfrageMailInput): string {
  const titel = bereinige(input.produkt.title) || input.produkt.id
  const variante = input.mehrereVarianten && input.variante.title ? ` (${bereinige(input.variante.title)})` : ""
  return `Nachbestell-Anfrage: ${titel}${variante} – ${input.menge} Stk.`
}

export function renderAusverkauftAnfrage(
  input: AnfrageMailInput,
  zeit: Date = new Date(),
  env: UrlEnv = process.env
): EmailContent {
  const backend = publicUrl("MEDUSA_BACKEND_URL", env)
  const adminProdukt = sicher(() =>
    adminUrl(backend, `/products/${encodeURIComponent(input.produkt.id)}`).toString()
  )
  const shopProdukt = input.produkt.handle
    ? `${publicUrl("STORE_URL", env)}/products/${encodeURIComponent(input.produkt.handle)}`
    : undefined
  const adminKunde = input.kunde
    ? sicher(() => adminUrl(backend, `/customers/${encodeURIComponent(input.kunde!.id)}`).toString())
    : undefined

  const email = bereinige(input.email)
  const absender = input.kunde
    ? `${input.kunde.name ? `${bereinige(input.kunde.name)}, ` : ""}Kundenkonto`
    : "Gast (ohne Konto)"

  // [Beschriftung, Text, Link]
  const felder: Array<[string, string, string | undefined]> = [
    ["Artikel", bereinige(input.produkt.title) || input.produkt.id, undefined],
    ["Variante", bereinige(input.variante.title) || "–", undefined],
    ["SKU", input.variante.sku ? bereinige(input.variante.sku) : "–", undefined],
    ["Menge", `${input.menge} Stk.`, undefined],
    ["E-Mail", email, `mailto:${email}`],
    ["Von", absender, adminKunde],
    ["Im Admin", adminProdukt ?? "–", adminProdukt],
    ["Im Shop", shopProdukt ?? "–", shopProdukt],
    ["Zeit", formatZeit(zeit), undefined],
  ]

  const titel = "Anfrage für einen ausverkauften Artikel"
  const text = [
    titel,
    "",
    ...felder.map(([label, wert, link]) => (label === "Von" && link ? `${label}: ${wert} (${link})` : `${label}: ${wert}`)),
    "",
    "Unverbindlich: Die Kundin hat nichts bezahlt und nichts bestellt. Antworte direkt an die E-Mail-Adresse oben.",
  ].join("\n")

  const rows = felder
    .map(([label, wert, link]) => {
      const inhalt = link ? `<a href="${escapeHtml(link)}">${escapeHtml(wert)}</a>` : escapeHtml(wert)
      return (
        `<tr><td style="padding:4px 12px 4px 0;vertical-align:top;color:#555"><strong>${escapeHtml(label)}</strong></td>` +
        `<td style="padding:4px 0">${inhalt}</td></tr>`
      )
    })
    .join("")
  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#111">` +
    `<h2 style="margin:0 0 12px">${escapeHtml(titel)}</h2>` +
    `<table style="border-collapse:collapse">${rows}</table>` +
    `<p style="margin:16px 0 0;color:#555">Unverbindlich: Die Kundin hat nichts bezahlt und nichts bestellt. ` +
    `Antworte direkt an die E-Mail-Adresse oben.</p></div>`

  return { subject: ausverkauftAnfrageBetreff(input), text, html }
}
