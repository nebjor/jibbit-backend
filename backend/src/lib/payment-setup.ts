/**
 * Die Kasse scheitert mit einem nackten 500, wenn die Region einen Zahlungsanbieter anbietet, den
 * der laufende Prozess nicht registriert hat. `GET /store/payment-providers` filtert nicht nach
 * `is_enabled`, die Storefront kann das also nicht erkennen. Deshalb der Abgleich gegen die
 * Umgebung.
 */

import {
  isZahlsPluginConfigured,
  missingZahlsPluginEnv,
  ZahlsPluginEnv,
  zahlsEnvHinweise,
  ZAHLS_PROVIDER_ID,
} from "./zahls-plugin"

/** Autorisiert ohne Geldfluss, nur für Dev und CI. */
export const SYSTEM_DEFAULT_PROVIDER_ID = "pp_system_default"

export interface RegionSetup {
  id: string
  name: string
  currencyCode: string
  providerIds: string[]
}

export interface PaymentSetupInput {
  regions: RegionSetup[]
  registeredProviderIds: string[]
  env: ZahlsPluginEnv & {
    NODE_ENV?: string
  }
}

export type FindingLevel = "fehler" | "warnung" | "ok"

export interface Finding {
  level: FindingLevel
  /** Enthält nie einen Schlüsselwert. */
  text: string
}

/**
 * `pp_system_default` registriert Medusa immer selbst; für `pp_zahls_zahls` gilt dieselbe Bedingung
 * wie in medusa-config.ts.
 */
export function expectedRegisteredProviders(
  env: PaymentSetupInput["env"],
): string[] {
  return [
    SYSTEM_DEFAULT_PROVIDER_ID,
    ...(isZahlsPluginConfigured(env) ? [ZAHLS_PROVIDER_ID] : []),
  ]
}

/**
 * Reihenfolge der Befunde: zuerst, was die Kasse gerade blockiert, dann, was sie demnächst
 * blockiert.
 */
export function analysePaymentSetup(input: PaymentSetupInput): Finding[] {
  const { regions, registeredProviderIds, env } = input
  const registered = new Set(registeredProviderIds)
  const findings: Finding[] = []
  const produktion = env.NODE_ENV === "production"

  for (const region of regions) {
    const fehlend = region.providerIds.filter((id) => !registered.has(id))
    for (const id of fehlend) {
      findings.push({
        level: "fehler",
        text:
          `Region «${region.name}» bietet ${id} an, dieser Prozess hat den ` +
          `Provider aber NICHT registriert. Jede Zahlung über ihn scheitert ` +
          `mit «Unable to retrieve the payment provider with id: ${id}» — ` +
          `die Kasse zeigt dem Kunden «Die Zahlung liess sich nicht ` +
          `vorbereiten».`,
      })
    }

    // In Produktion nimmt die Storefront pp_system_default nicht (jibbit-frontend,
    // lib/checkout/payment.ts, `systemDefaultAllowed`).
    const brauchbar = region.providerIds.filter(
      (id) =>
        registered.has(id) && !(produktion && id === SYSTEM_DEFAULT_PROVIDER_ID),
    )
    if (!brauchbar.length) {
      findings.push({
        level: "fehler",
        text:
          `Region «${region.name}» hat keine für die Storefront brauchbare ` +
          `Zahlart` +
          (produktion
            ? " (pp_system_default zählt in Produktion nicht — er autorisiert ohne Geldfluss)."
            : "."),
      })
    } else if (produktion && region.providerIds.includes(SYSTEM_DEFAULT_PROVIDER_ID)) {
      findings.push({
        level: "warnung",
        text:
          `Region «${region.name}» führt noch pp_system_default. Vor dem ` +
          `Livegang von der Region nehmen — er autorisiert OHNE Geldfluss.`,
      })
    }

    if (!region.providerIds.includes(ZAHLS_PROVIDER_ID)) {
      findings.push({
        level: "warnung",
        text:
          `Region «${region.name}» führt ${ZAHLS_PROVIDER_ID} nicht. ` +
          `Admin → Einstellungen → Regionen → Zahlungsanbieter → zahls.ch.`,
      })
    }
  }

  if (!regions.length) {
    findings.push({ level: "fehler", text: "Es gibt gar keine Region." })
  }

  const fehlendeEnv = missingZahlsPluginEnv(env)
  if (fehlendeEnv.length) {
    findings.push({
      level: "fehler",
      text:
        `zahls.ch ist in dieser Umgebung nicht konfiguriert — es fehlt: ` +
        `${fehlendeEnv.join(", ")}. Ohne alle drei Werte registriert ` +
        `medusa-config.ts den Provider nicht (dieselbe Warnung steht beim ` +
        `Start im Log).`,
    })
  }

  for (const hinweis of zahlsEnvHinweise(env)) {
    findings.push({
      level: fehlendeEnv.length ? "fehler" : "warnung",
      text: hinweis,
    })
  }

  if (!findings.some((f) => f.level === "fehler")) {
    findings.push({
      level: "ok",
      text: "Jede Region hat eine Zahlart, die dieser Prozess auch bedienen kann.",
    })
  }

  return findings
}

export function hatFehler(findings: Finding[]): boolean {
  return findings.some((f) => f.level === "fehler")
}
