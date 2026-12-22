/**
 * Wie wird ein aus Odoo importierter Kunde anmeldefähig? Zwei Fallen:
 * 1. Ohne `provider_identity` antwortet «Passwort vergessen» mit 201, verschickt aber nie eine
 *    Mail.
 * 2. Der Unique-Index auf `customer` geht über `(email, has_account)`. Registriert sich ein
 *    importierter Kunde neu, entsteht eine zweite Zeile, und Bestellungen und Adressen bleiben an
 *    der ersten.
 * Darum werden bestehende Datensätze übernommen statt neu angelegt.
 */

/**
 * `source` setzt import-customers.ts, `imported_from` setzt prepare-odoo-logins.ts. Beide zählen.
 */
export function isOdooImport(metadata: Record<string, unknown> | null | undefined): boolean {
  return metadata?.source === "odoo" || metadata?.imported_from === "odoo"
}

/**
 * import-customers.ts schreibt die ID als Zahl, dieses Modul als String. Jeder Vergleich muss
 * deshalb durch diese Funktion gehen.
 */
export function odooPartnerIdOf(
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  const raw = metadata?.odoo_partner_id
  if (raw == null || raw === "") return null
  return String(raw)
}

export interface MatchedCustomer {
  id: string
  hasAccount: boolean
}

export interface MatchedIdentity {
  authIdentityId: string
  /** `app_metadata.customer_id` */
  customerId: string | null
}

export interface ClaimInput {
  /** Gefunden über `metadata.odoo_partner_id` oder über die Adresse mit `has_account = false`. */
  imported: MatchedCustomer | null
  /** `has_account = true`: nach dem Import selbst registriert. */
  registered: MatchedCustomer | null
  identity: MatchedIdentity | null
}

export type ClaimDecision =
  | { action: "skip"; reason: "bereits-anmeldefaehig" }
  /** Nur verknüpfen, kein neues Passwort. */
  | { action: "link"; customerId: string; authIdentityId: string }
  /** Identität mit Zufallspasswort anlegen und verknüpfen. */
  | { action: "claim"; customerId: string; setHasAccount: boolean }
  | { action: "create" }
  /** Wird nur gemeldet: Ein falsch zusammengeführtes Konto ist schlimmer als ein gemeldetes. */
  | { action: "conflict"; reason: "doppelter-kunde" }

export function decideClaim(input: ClaimInput): ClaimDecision {
  const { imported, registered, identity } = input

  // Muss vor der Erfolgsprüfung stehen: Meist funktioniert die Anmeldung bereits, während die
  // Bestellhistorie an der zweiten Zeile hängt. Sonst bliebe die Dublette unentdeckt.
  if (imported && registered && imported.id !== registered.id) {
    return { action: "conflict", reason: "doppelter-kunde" }
  }

  // Schon fertig: Das Skript muss wiederholbar sein.
  if (identity?.customerId) {
    return { action: "skip", reason: "bereits-anmeldefaehig" }
  }

  const target = registered ?? imported

  // Gefährlicher Zustand: Eine Identität ohne `customer_id` gilt Medusa als nicht beansprucht, und
  // `register()` überschreibt ihr Passwort ohne Bestätigung per Mail. Die Verknüpfung schliesst
  // diese Lücke, das Passwort bleibt unberührt.
  if (identity && target) {
    return { action: "link", customerId: target.id, authIdentityId: identity.authIdentityId }
  }

  if (target) {
    return { action: "claim", customerId: target.id, setHasAccount: !target.hasAccount }
  }

  return { action: "create" }
}
