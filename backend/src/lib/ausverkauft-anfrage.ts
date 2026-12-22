import { getVariantAvailability, getTotalVariantAvailability } from "@medusajs/framework/utils"

import type { EmailContent } from "./notify"
import { adminUrl, escapeHtml } from "./email-format"
import { bereinige, formatZeit } from "./produktwunsch"
import { publicUrl } from "./public-urls"

export const AUSVERKAUFT_ANFRAGE_TEMPLATE = "ausverkauft-anfrage"

const STUNDE = 60 * 60 * 1000
const TAG = 24 * STUNDE

export const AUSVERKAUFT_ANFRAGE_LIMITS = {
  proAdresse: { max: 10, windowMs: STUNDE },
  insgesamt: { max: 20, windowMs: STUNDE },
  duplikatMs: TAG,
} as const

type Query = Parameters<typeof getVariantAvailability>[0]

export interface AnfrageVariante {
  id: string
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
      ausverkauft: istAusverkauft(v, bestand[v.id]?.availability),
    })),
  }
}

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

type UrlEnv = Partial<Record<"STORE_URL" | "MEDUSA_BACKEND_URL", string>>

/** Ein Link, der nie wirft: lieber «–» in der Mail als gar keine Mail. */
function sicher(bau: () => string): string | undefined {
  try {
    return bau()
  } catch {
    return undefined
  }
}

export function renderAusverkauftAnfrage(
  produkt: Pick<AnfrageProdukt, "id" | "title" | "handle">,
  zeit: Date = new Date(),
  env: UrlEnv = process.env
): EmailContent {
  const name = bereinige(produkt.title) || produkt.id
  const admin = sicher(() =>
    adminUrl(publicUrl("MEDUSA_BACKEND_URL", env), `/products/${encodeURIComponent(produkt.id)}`).toString()
  )
  const shop = produkt.handle
    ? `${publicUrl("STORE_URL", env)}/products/${encodeURIComponent(produkt.handle)}`
    : undefined

  const titel = "Jemand möchte diesen ausverkauften Artikel wieder"
  const felder: Array<[label: string, wert: string, link?: string]> = [
    ["Artikel", name],
    ["Im Admin", admin ?? "–", admin],
    ["Im Shop", shop ?? "–", shop],
    ["Zeit", formatZeit(zeit)],
  ]

  const rows = felder
    .map(([label, wert, link]) => {
      const inhalt = link ? `<a href="${escapeHtml(link)}">${escapeHtml(wert)}</a>` : escapeHtml(wert)
      return (
        `<tr><td style="padding:4px 12px 4px 0;vertical-align:top;color:#555"><strong>${escapeHtml(label)}</strong></td>` +
        `<td style="padding:4px 0">${inhalt}</td></tr>`
      )
    })
    .join("")

  return {
    subject: `Ausverkauft, aber gefragt: ${name}`,
    text: [titel, "", ...felder.map(([label, wert]) => `${label}: ${wert}`)].join("\n"),
    html:
      `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#111">` +
      `<h2 style="margin:0 0 12px">${escapeHtml(titel)}</h2>` +
      `<table style="border-collapse:collapse">${rows}</table></div>`,
  }
}
