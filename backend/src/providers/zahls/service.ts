import type { AuthorizePaymentInput, AuthorizePaymentOutput } from "@medusajs/framework/types"
import plugin from "@zahls/medusa-plugin/providers/zahls"

const Plugin = plugin.services[0] as unknown as new (...args: any[]) => {
  getPaymentStatus(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput>
}

/**
 * Das zahls.ch-Plugin, aber ohne Bestellungen auf offene Zahlungen.
 *
 * Beim Abschliessen meldet das Plugin eine noch nicht bezahlte Zahlung als
 * «pending_authorization». Seit Medusa 2.22 heisst das: Bestellung anlegen, das
 * Geld kommt später (gedacht für Banküberweisung). Hier gilt sie als nicht
 * bezahlt, und Medusa bricht ab.
 *
 * Liegt in src/providers, weil scripts/deploy.sh bei Änderungen in src/modules
 * eine Datenbank-Migration vermutet.
 */
export class ZahlsNurBezahlt extends Plugin {
  async authorizePayment(input: AuthorizePaymentInput) {
    return this.getPaymentStatus(input)
  }
}
