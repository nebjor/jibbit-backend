import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework/subscribers"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { isOdooImport } from "../lib/odoo-login-claim"

/**
 * Der Unique-Index auf `customer` geht über `(email, has_account)`: Registriert sich ein
 * importierter Kunde neu, entsteht eine zweite Zeile, und Bestellungen und Adressen hängen an der
 * ersten. Verhindern soll das `prepare-odoo-logins.ts`; hier wird nur gewarnt.
 * Nicht automatisch zusammenführen: Welche Adressen und Bestellungen gelten, entscheidet ein Mensch
 * im Admin.
 */
export default async function duplicateOdooCustomerWarning({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  if (!data?.id) return

  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const customerService = container.resolve(Modules.CUSTOMER)

  try {
    const customer = await customerService.retrieveCustomer(data.id, {
      select: ["id", "email", "has_account"],
    })
    // Der Import selbst legt Datensätze ohne Konto an und würde sonst jedes Mal warnen.
    if (!customer?.email || !customer.has_account) return

    const gleiche = await customerService.listCustomers(
      { email: customer.email },
      { select: ["id", "has_account", "metadata"], take: 10 },
    )

    const importiert = gleiche.find(
      (c) =>
        c.id !== customer.id &&
        isOdooImport(c.metadata as Record<string, unknown> | null),
    )
    if (!importiert) return

    // Keine Adresse im Log, die IDs genügen.
    logger.warn(
      `[odoo] Doppelter Kunde: neues Konto ${customer.id} zur selben Adresse wie der ` +
        `importierte Datensatz ${importiert.id}. Bestellhistorie und Adressen hängen am ` +
        `importierten. Im Admin zusammenführen — und prüfen, ob ` +
        `prepare-odoo-logins.ts nach dem Import gelaufen ist.`,
    )
  } catch (err) {
    logger.warn(
      `[odoo] Dublettenprüfung fehlgeschlagen: ${
        err instanceof Error ? err.name : "unbekannter Fehler"
      }`,
    )
  }
}

export const config: SubscriberConfig = {
  event: "customer.created",
}
