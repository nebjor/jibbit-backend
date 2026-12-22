/**
 * Warum meldet die Kasse «Die Zahlung liess sich nicht vorbereiten»? Liest nur und nennt fehlende
 * ZAHLS_*-Werte beim Namen, nie den Wert. Hintergrund: src/lib/payment-setup.ts
 *   docker compose exec medusa npx medusa exec ./src/scripts/check-payment-setup.js
 * Lokal heisst die Datei `.ts`, im Container liegt nur kompilierter Code.
 */

import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import {
  analysePaymentSetup,
  expectedRegisteredProviders,
  hatFehler,
  RegionSetup,
} from "../lib/payment-setup"

const SYMBOL: Record<string, string> = {
  fehler: "✗",
  warnung: "!",
  ok: "✓",
}

export default async function checkPaymentSetup({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const paymentModuleService = container.resolve(Modules.PAYMENT)

  const { data: regionRows } = await query.graph({
    entity: "region",
    fields: [
      "id",
      "name",
      "currency_code",
      "payment_providers.id",
      "payment_providers.is_enabled",
    ],
  })

  const regions: RegionSetup[] = (regionRows as any[]).map((r) => ({
    id: String(r.id),
    name: String(r.name ?? r.id),
    currencyCode: String(r.currency_code ?? "").toUpperCase(),
    providerIds: (r.payment_providers ?? [])
      .map((p: any) => String(p?.id ?? ""))
      .filter(Boolean),
  }))

  const dbProviders = await paymentModuleService.listPaymentProviders({})

  /**
   * Aus der Umgebung abgeleitet: Es ist dieselbe Bedingung, die medusa-config.ts beim Start
   * auswertet.
   */
  const registeredProviderIds = expectedRegisteredProviders(process.env)

  logger.info("─── Umgebung ───────────────────────────────────────────────")
  logger.info(`NODE_ENV = ${process.env.NODE_ENV ?? "(nicht gesetzt)"}`)
  logger.info(
    `Dieser Prozess registriert: ${registeredProviderIds.join(", ")}`
  )

  logger.info("─── Provider in der Datenbank ──────────────────────────────")
  if (!dbProviders.length) {
    logger.info("(keine)")
  }
  for (const p of dbProviders) {
    logger.info(
      `${p.id}  (is_enabled laut DB: ${p.is_enabled}; auf 2.13.6 nicht aussagekräftig)`
    )
  }

  logger.info("─── Regionen ───────────────────────────────────────────────")
  for (const region of regions) {
    logger.info(
      `${region.name} [${region.currencyCode}] → ` +
        (region.providerIds.length ? region.providerIds.join(", ") : "(keine Zahlart)")
    )
  }

  logger.info("─── Befund ─────────────────────────────────────────────────")
  const findings = analysePaymentSetup({
    regions,
    registeredProviderIds,
    env: process.env,
  })
  for (const f of findings) {
    const line = `${SYMBOL[f.level]} ${f.text}`
    if (f.level === "fehler") logger.error(line)
    else if (f.level === "warnung") logger.warn(line)
    else logger.info(line)
  }

  if (hatFehler(findings)) {
    logger.error(
      "Solange oben ein ✗ steht, kann die Kasse keine Zahlung vorbereiten."
    )
    process.exitCode = 1
  }
}
