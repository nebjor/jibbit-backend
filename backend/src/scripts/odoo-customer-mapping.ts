/**
 * Reine Rechenlogik ohne @medusajs-Importe, damit sie ohne Datenbank testbar ist.
 * Odoo kennt für alles ein Modell, res.partner: Firma, Einkäufer, Rechnungsadresse und Lager sind
 * vier Zeilen, verbunden über `parent_id` und unterschieden über `type`. Medusa kennt `customer`
 * (E-Mail = Identität) und `customer_address`.
 * Regeln:
 * 1. Nur ein Partner mit brauchbarer E-Mail wird ein Kunde.
 * 2. Kinder mit `type` ≠ 'contact' sind Adressen, auch mit eigener E-Mail und auch bei unbekannten
 *    Werten: Odoo hat mehr Auswahlwerte, als die Dokumentation nennt.
 * 3. Kinder mit `type` = 'contact' werden mit E-Mail ein eigener Kunde, sonst übersprungen.
 * 4. Hat die Firma keine E-Mail, ihre Ansprechperson aber schon, erbt diese die Adressen der Firma.
 * 5. Mehrere Partner mit derselben E-Mail werden ein Kunde, siehe `byPrecedence`.
 * 6. Adressen ohne Ländercode werden verworfen: Sie würden erst im Checkout auffallen.
 *    `defaultCountryCode` unterstellt ein Land.
 * Nicht übernommen werden Passwörter und Bestellungen, siehe docs/odoo-datenmigration.md.
 */

/** Eine Zeile aus partners.json (scripts/odoo-export-customers.mjs). */
export type OdooPartner = {
  id: number
  name?: string | null
  display_name?: string | null
  is_company?: boolean
  company_type?: string | null
  parent_id?: number | null
  parent_name?: string | null
  type?: string | null
  email?: string | null
  phone?: string | null
  mobile?: string | null
  street?: string | null
  street2?: string | null
  city?: string | null
  zip?: string | null
  state_code?: string | null
  state_name?: string | null
  country_code?: string | null
  country_name?: string | null
  vat?: string | null
  lang?: string | null
  ref?: string | null
  function?: string | null
  title?: string | null
  customer_rank?: number | null
  supplier_rank?: number | null
  active?: boolean
  commercial_partner_id?: number | null
  commercial_partner_name?: string | null
  pricelist_id?: number | null
  pricelist?: string | null
  create_date?: string | null
  write_date?: string | null
}

export type PlannedAddress = {
  odoo_partner_id: number
  address_name: string | null
  company: string | null
  first_name: string | null
  last_name: string | null
  address_1: string | null
  address_2: string | null
  city: string | null
  postal_code: string | null
  province: string | null
  country_code: string
  phone: string | null
  is_default_billing: boolean
  is_default_shipping: boolean
}

export type PlannedCustomer = {
  /** Getrimmt und kleingeschrieben, der Abgleichschlüssel. */
  email: string
  first_name: string | null
  last_name: string | null
  company_name: string | null
  phone: string | null
  odoo_partner_id: number
  /** Inklusive odoo_partner_id. */
  merged_partner_ids: number[]
  metadata: Record<string, string | number | boolean | null>
  addresses: PlannedAddress[]
}

export type SkipReason =
  | "ohne-email"
  | "email-unbrauchbar"
  | "kein-kunde"
  | "archiviert"
  | "adresse-ohne-land"
  | "adresse-leer"
  | "adresse-ohne-kunde"

export type SkippedPartner = {
  odoo_partner_id: number
  reason: SkipReason
  /** Nur IDs, nie Namen oder E-Mail-Adressen (DSG). */
  parent_id?: number | null
  /**
   * Gesetzt, wenn die Adressen an eine Ansprechperson übergegangen sind. Sonst meldete der Import
   * die Firma als «nicht anlegbar», obwohl ihre Daten angekommen sind.
   */
  represented_by?: number
}

export type PlanOptions = {
  existingEmails?: Iterable<string>
  includeInactive?: boolean
  /** Lieferanten, Mitarbeiter. */
  includeNonCustomers?: boolean
  /** Für Adressen ohne Land in Odoo, z. B. "ch". */
  defaultCountryCode?: string
}

export type ImportPlan = {
  create: PlannedCustomer[]
  /** In Medusa schon vorhanden, nichts zu tun. */
  existing: PlannedCustomer[]
  skipped: SkippedPartner[]
  stats: {
    partners_in: number
    customers_planned: number
    to_create: number
    already_in_medusa: number
    merged_duplicate_groups: number
    merged_partners: number
    addresses_planned: number
    skipped_no_email: number
    skipped_unusable_email: number
    skipped_not_a_customer: number
    skipped_archived: number
    addresses_without_country: number
    addresses_orphaned: number
  }
}

/** Alles andere gilt als Adresse, auch unbekannte Werte (Regel 2). */
const CONTACT_TYPES = new Set(["contact"])

const clean = (v?: string | null): string | null => {
  const s = (v ?? "").trim()
  return s.length ? s : null
}

/**
 * Odoo lässt in `email` alles zu: mehrere Adressen, "Anna Muster <anna@example.ch>", "-", "keine".
 */
export function normalizeEmail(raw?: string | null): string | null {
  let s = (raw ?? "").trim()
  if (!s) {
    return null
  }

  const angled = s.match(/<([^>]+)>/)
  if (angled) {
    s = angled[1]
  }

  // Ein Kunde hat in Medusa nur eine E-Mail: die erste zählt.
  s = s.split(/[,;\s]+/).filter(Boolean)[0] ?? ""
  s = s.toLowerCase()

  // Bewusst konservativ: ein @, danach mindestens ein Punkt.
  if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(s)) {
    return null
  }

  return s
}

/**
 * Der letzte Teil gilt als Nachname, "von Muster" ist nicht erkennbar. "Muster, Anna" kommt aus
 * Odoo-Listenimporten.
 */
export function splitName(raw?: string | null): {
  first_name: string | null
  last_name: string | null
} {
  const s = clean(raw)
  if (!s) {
    return { first_name: null, last_name: null }
  }

  if (s.includes(",")) {
    const [last, ...rest] = s.split(",")
    const first = clean(rest.join(" "))
    if (clean(last) && first) {
      return { first_name: first, last_name: clean(last) }
    }
  }

  const parts = s.split(/\s+/)
  if (parts.length === 1) {
    return { first_name: parts[0], last_name: null }
  }

  return {
    first_name: parts.slice(0, -1).join(" "),
    last_name: parts[parts.length - 1],
  }
}

/** Odoo: "de_CH". */
const normalizeLang = (v?: string | null): string | null => {
  const s = clean(v)
  return s ? s.replace("_", "-") : null
}

const isAddressChild = (p: OdooPartner): boolean =>
  p.parent_id != null && !CONTACT_TYPES.has(p.type ?? "contact")

function completeness(p: OdooPartner): number {
  return [p.name, p.phone ?? p.mobile, p.street, p.city, p.zip, p.country_code].filter(
    (v) => clean(v as string | null | undefined) !== null
  ).length
}

/**
 * Welcher Partner führt den Kunden an? Die Kriterien müssen eindeutig sein, damit ein zweiter Lauf
 * dasselbe ergibt; die kleinere Odoo-ID entscheidet zuletzt. Eigenständig geht vor Unterkontakt: Es
 * gewinnt die Firma, den Namen holt sich der Kunde von der Person.
 */
export function byPrecedence(a: OdooPartner, b: OdooPartner): number {
  const active = Number(b.active !== false) - Number(a.active !== false)
  if (active) return active

  const rank = (b.customer_rank ?? 0) - (a.customer_rank ?? 0)
  if (rank) return rank

  const top = Number(a.parent_id == null) - Number(b.parent_id == null)
  if (top) return -top

  const complete = completeness(b) - completeness(a)
  if (complete) return complete

  const written = (b.write_date ?? "").localeCompare(a.write_date ?? "")
  if (written) return written

  return a.id - b.id
}

/**
 * Die ganze Gruppe, nicht nur der Sieger: Aus den übrigen werden fehlende Felder nachgefüllt
 * (`firstOf`), und das darf nicht von der Reihenfolge im Export abhängen.
 */
export function rankGroup(group: OdooPartner[]): OdooPartner[] {
  return [...group].sort(byPrecedence)
}

type AddressDraft = {
  address: PlannedAddress | null
  skip: SkippedPartner | null
}

function toAddress(
  p: OdooPartner,
  opts: PlanOptions
): AddressDraft {
  const street = clean(p.street)
  const city = clean(p.city)
  const zip = clean(p.zip)

  // Leere Adresszeilen sind in Odoo die Regel.
  if (!street && !city && !zip) {
    return { address: null, skip: null }
  }

  const country = (clean(p.country_code) ?? opts.defaultCountryCode ?? "").toLowerCase()
  if (!country) {
    return {
      address: null,
      skip: { odoo_partner_id: p.id, reason: "adresse-ohne-land", parent_id: p.parent_id ?? null },
    }
  }

  const isCompanyRow = p.is_company === true
  const names = isCompanyRow ? { first_name: null, last_name: null } : splitName(p.name)

  return {
    address: {
      odoo_partner_id: p.id,
      // Bei Unteradressen ist `name` das Label ("Buchhaltung", "Filiale Bahnhof").
      address_name: p.parent_id != null ? clean(p.name) : null,
      company: isCompanyRow ? clean(p.name) : clean(p.parent_name),
      first_name: names.first_name,
      last_name: names.last_name,
      address_1: street,
      address_2: clean(p.street2),
      city,
      postal_code: zip,
      // Medusa erwartet ISO 3166-2 kleingeschrieben, Odoo liefert "ZH".
      province: clean(p.state_code)?.toLowerCase() ?? null,
      country_code: country,
      phone: clean(p.phone) ?? clean(p.mobile),
      is_default_billing: false,
      is_default_shipping: false,
    },
    skip: null,
  }
}

const addressKey = (a: PlannedAddress): string =>
  [a.address_1, a.postal_code, a.city, a.country_code]
    .map((v) => (v ?? "").toLowerCase().replace(/\s+/g, " ").trim())
    .join("|")

/**
 * Ohne Unteradresse vom Typ 'invoice' oder 'delivery' übernimmt die erste, also die des Kunden
 * selbst.
 */
function markDefaults(
  addresses: PlannedAddress[],
  typeOf: Map<number, string | null>
): void {
  if (!addresses.length) {
    return
  }

  const invoice = addresses.find((a) => typeOf.get(a.odoo_partner_id) === "invoice")
  const delivery = addresses.find((a) => typeOf.get(a.odoo_partner_id) === "delivery")

  ;(invoice ?? addresses[0]).is_default_billing = true
  ;(delivery ?? addresses[0]).is_default_shipping = true
}

/**
 * Ohne Seiteneffekte. Die bereits angelegten E-Mail-Adressen (`existingEmails`) machen den Import
 * wiederholbar.
 */
export function planCustomerImport(
  partners: OdooPartner[],
  opts: PlanOptions = {}
): ImportPlan {
  const skipped: SkippedPartner[] = []
  const byId = new Map<number, OdooPartner>(partners.map((p) => [p.id, p]))
  const typeOf = new Map<number, string | null>(partners.map((p) => [p.id, p.type ?? null]))

  const childrenOf = new Map<number, OdooPartner[]>()
  for (const p of partners) {
    if (p.parent_id == null) {
      continue
    }
    const list = childrenOf.get(p.parent_id) ?? []
    list.push(p)
    childrenOf.set(p.parent_id, list)
  }
  for (const list of childrenOf.values()) {
    list.sort((a, b) => a.id - b.id)
  }

  const candidates: { partner: OdooPartner; email: string }[] = []

  for (const p of partners) {
    if (isAddressChild(p)) {
      continue // Adresse, wird unten eingesammelt
    }

    if (p.active === false && !opts.includeInactive) {
      skipped.push({ odoo_partner_id: p.id, reason: "archiviert" })
      continue
    }

    // Unterkontakte einer Kundenfirma haben selbst Rang 0 und zählen trotzdem.
    const rank = p.customer_rank ?? 0
    const inheritsRank = p.parent_id != null
    if (rank <= 0 && !inheritsRank && !opts.includeNonCustomers) {
      skipped.push({ odoo_partner_id: p.id, reason: "kein-kunde" })
      continue
    }

    const rawEmail = clean(p.email)
    if (!rawEmail) {
      skipped.push({ odoo_partner_id: p.id, reason: "ohne-email", parent_id: p.parent_id ?? null })
      continue
    }

    const email = normalizeEmail(rawEmail)
    if (!email) {
      skipped.push({
        odoo_partner_id: p.id,
        reason: "email-unbrauchbar",
        parent_id: p.parent_id ?? null,
      })
      continue
    }

    candidates.push({ partner: p, email })
  }

  const candidateIds = new Set(candidates.map((c) => c.partner.id))

  // Adress-Kinder gehen an den Elternteil; ist der kein Kunde, an dessen erste Ansprechperson mit
  // E-Mail (Regel 4).
  const representativeOf = new Map<number, number>()
  for (const p of partners) {
    if (candidateIds.has(p.id)) {
      continue
    }
    const rep = (childrenOf.get(p.id) ?? []).find((c) => candidateIds.has(c.id))
    if (rep) {
      representativeOf.set(p.id, rep.id)
    }
  }

  for (const entry of skipped) {
    const rep = representativeOf.get(entry.odoo_partner_id)
    if (rep !== undefined) {
      entry.represented_by = rep
    }
  }

  const ownerOf = (p: OdooPartner): number | null => {
    if (candidateIds.has(p.id)) {
      return p.id
    }
    const parent = p.parent_id != null ? byId.get(p.parent_id) : undefined
    if (!parent) {
      return representativeOf.get(p.id) ?? null
    }
    if (candidateIds.has(parent.id)) {
      return parent.id
    }
    return representativeOf.get(parent.id) ?? null
  }

  const addressesFor = new Map<number, PlannedAddress[]>()
  let addressesWithoutCountry = 0
  let addressesOrphaned = 0

  // addresses[0] muss die Adresse des Kunden selbst sein: Rückfall für beide Defaults.
  const inAddressOrder = [
    ...partners.filter((p) => candidateIds.has(p.id)),
    ...partners.filter((p) => !candidateIds.has(p.id)),
  ]

  for (const p of inAddressOrder) {
    if (p.active === false && !opts.includeInactive && !candidateIds.has(p.id)) {
      // Eine archivierte Unteradresse gibt es nicht mehr.
      continue
    }

    const { address, skip } = toAddress(p, opts)

    if (skip) {
      addressesWithoutCountry++
      skipped.push(skip)
      continue
    }
    if (!address) {
      continue
    }

    const owner = ownerOf(p)
    if (owner == null) {
      addressesOrphaned++
      skipped.push({
        odoo_partner_id: p.id,
        reason: "adresse-ohne-kunde",
        parent_id: p.parent_id ?? null,
      })
      continue
    }

    const list = addressesFor.get(owner) ?? []
    if (!list.some((a) => addressKey(a) === addressKey(address))) {
      list.push(address)
    }
    addressesFor.set(owner, list)
  }

  const groups = new Map<string, OdooPartner[]>()
  for (const c of candidates) {
    const list = groups.get(c.email) ?? []
    list.push(c.partner)
    groups.set(c.email, list)
  }

  const existing = new Set(
    [...(opts.existingEmails ?? [])]
      .map((e) => normalizeEmail(e))
      .filter((e): e is string => e !== null)
  )

  const planned: PlannedCustomer[] = []
  let mergedGroups = 0
  let mergedPartners = 0

  for (const [email, group] of groups) {
    if (group.length > 1) {
      mergedGroups++
      mergedPartners += group.length - 1
    }

    const ordered = rankGroup(group)
    const winner = ordered[0]

    const firstOf = <T>(pick: (p: OdooPartner) => T | null | undefined): T | null => {
      for (const p of ordered) {
        const v = pick(p)
        if (v !== null && v !== undefined && v !== "") {
          return v
        }
      }
      return null
    }

    const companyRow = ordered.find((p) => p.is_company === true)
    const company_name =
      clean(companyRow?.name) ?? firstOf((p) => clean(p.parent_name))

    // Nur Personenzeilen: Aus "Muster Kiosk GmbH" soll kein Vorname werden.
    const personRow = ordered.find((p) => p.is_company !== true && clean(p.name))
    const names = personRow
      ? splitName(personRow.name)
      : { first_name: null, last_name: null }

    const merged_partner_ids = ordered.map((p) => p.id)

    const addresses: PlannedAddress[] = []
    for (const id of merged_partner_ids) {
      for (const a of addressesFor.get(id) ?? []) {
        if (!addresses.some((x) => addressKey(x) === addressKey(a))) {
          addresses.push(a)
        }
      }
    }
    markDefaults(addresses, typeOf)

    planned.push({
      email,
      first_name: names.first_name,
      last_name: names.last_name,
      company_name,
      phone: firstOf((p) => clean(p.phone) ?? clean(p.mobile)),
      odoo_partner_id: winner.id,
      merged_partner_ids,
      metadata: {
        source: "odoo",
        odoo_partner_id: winner.id,
        // Als String, damit die Liste in Admin-Filtern lesbar bleibt.
        odoo_partner_ids: merged_partner_ids.join(","),
        odoo_commercial_partner_id: winner.commercial_partner_id ?? null,
        odoo_pricelist: clean(winner.pricelist),
        odoo_vat: firstOf((p) => clean(p.vat)),
        odoo_lang: firstOf((p) => normalizeLang(p.lang)),
        odoo_ref: firstOf((p) => clean(p.ref)),
        // Noch kein Konto, weil das Odoo-Passwort nicht migrierbar ist.
        imported_without_account: true,
      },
      addresses,
    })
  }

  // Erleichtert den Vergleich zweier Probeläufe.
  planned.sort((a, b) => a.odoo_partner_id - b.odoo_partner_id)

  const create = planned.filter((p) => !existing.has(p.email))
  const alreadyThere = planned.filter((p) => existing.has(p.email))

  const count = (r: SkipReason) => skipped.filter((s) => s.reason === r).length

  return {
    create,
    existing: alreadyThere,
    skipped,
    stats: {
      partners_in: partners.length,
      customers_planned: planned.length,
      to_create: create.length,
      already_in_medusa: alreadyThere.length,
      merged_duplicate_groups: mergedGroups,
      merged_partners: mergedPartners,
      addresses_planned: create.reduce((n, c) => n + c.addresses.length, 0),
      skipped_no_email: count("ohne-email"),
      skipped_unusable_email: count("email-unbrauchbar"),
      skipped_not_a_customer: count("kein-kunde"),
      skipped_archived: count("archiviert"),
      addresses_without_country: addressesWithoutCountry,
      addresses_orphaned: addressesOrphaned,
    },
  }
}
