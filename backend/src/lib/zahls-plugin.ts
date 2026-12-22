/**
 * Ausgelagert aus medusa-config.ts, weil Jest jene Datei nicht laden kann.
 * Das Plugin wirft beim Laden, sobald apiKey, instance oder webhookSecret fehlt; dann käme Medusa
 * gar nicht hoch. Deshalb wird der Provider nur bei vollständiger Konfiguration registriert, siehe
 * docs/zahls-plugin.md.
 */

import { publicUrl } from "./public-urls"

export interface ZahlsPluginEnv {
  ZAHLS_INSTANCE?: string
  ZAHLS_API_KEY?: string
  ZAHLS_WEBHOOK_SECRET?: string
  ZAHLS_SUCCESS_URL?: string
  ZAHLS_FAILED_URL?: string
  ZAHLS_CANCEL_URL?: string
  STORE_URL?: string
  // Veraltete Namen, siehe ZAHLS_ENV_UMBENENNUNGEN.
  ZAHLS_API_SECRET?: string
  ZAHLS_API_BASE_URL?: string
  ZAHLS_ENABLED_PSPS?: string
  PAYREXX_INSTANCE?: string
  PAYREXX_API_SECRET?: string
  PAYREXX_WEBHOOK_SECRET?: string
  PAYREXX_API_BASE_URL?: string
  PAYREXX_ENABLED_PSPS?: string
}

/**
 * Medusa bildet die Kennung als `pp_${identifier}_${id}`; "zahls" kommt je einmal aus dem Plugin
 * und aus medusa-config.ts.
 */
export const ZAHLS_PROVIDER_ID = "pp_zahls_zahls"

/**
 * Medusas eingebaute Webhook-Route. Den GET, mit dem zahls.ch die Adresse beim Eintragen prüft,
 * beantwortet src/api/hooks/payment/zahls_zahls/route.ts.
 */
export const ZAHLS_WEBHOOK_PATH = "/hooks/payment/zahls_zahls"

export function isZahlsPluginConfigured(env: ZahlsPluginEnv): boolean {
  return Boolean(
    env.ZAHLS_INSTANCE?.trim() &&
      env.ZAHLS_API_KEY?.trim() &&
      env.ZAHLS_WEBHOOK_SECRET?.trim()
  )
}

/** Nennt nur Namen, nie Werte. */
export function missingZahlsPluginEnv(env: ZahlsPluginEnv): string[] {
  const missing: string[] = []
  if (!env.ZAHLS_INSTANCE?.trim()) missing.push("ZAHLS_INSTANCE")
  if (!env.ZAHLS_API_KEY?.trim()) missing.push("ZAHLS_API_KEY")
  if (!env.ZAHLS_WEBHOOK_SECRET?.trim()) missing.push("ZAHLS_WEBHOOK_SECRET")
  return missing
}

/**
 * Die .env auf dem Server wandert bei einem Deploy nicht mit. Steht dort nur der alte Name, läuft
 * der Shop scheinbar normal, aber jede Zahlung endet mit 500. medusa-config.ts bricht deshalb in
 * Produktion den Start ab.
 * Bei ZAHLS_API_SECRET bleibt der Wert gleich. PAYREXX_-Werte gehörten womöglich zu einem anderen
 * Konto und sind neu aus dem zahls.ch-Backend zu holen.
 */
export const ZAHLS_ENV_UMBENENNUNGEN: ReadonlyArray<{
  alt: keyof ZahlsPluginEnv
  neu: "ZAHLS_INSTANCE" | "ZAHLS_API_KEY" | "ZAHLS_WEBHOOK_SECRET"
  seit: string
  wert: string
}> = [
  {
    alt: "ZAHLS_API_SECRET",
    neu: "ZAHLS_API_KEY",
    seit: "03.09.2026",
    wert: "gleicher Wert",
  },
  {
    alt: "PAYREXX_INSTANCE",
    neu: "ZAHLS_INSTANCE",
    seit: "03.09.2026",
    wert: "Wert prüfen: Instanzname der zahls.ch-Instanz",
  },
  {
    alt: "PAYREXX_API_SECRET",
    neu: "ZAHLS_API_KEY",
    seit: "03.09.2026",
    wert: "Wert prüfen: API-Schlüssel aus dem zahls.ch-Backend",
  },
  {
    alt: "PAYREXX_WEBHOOK_SECRET",
    neu: "ZAHLS_WEBHOOK_SECRET",
    seit: "03.09.2026",
    wert: "Wert prüfen: Signatur-Schlüssel aus dem zahls.ch-Backend",
  },
]

export const ZAHLS_ENV_OHNE_FUNKTION: ReadonlyArray<keyof ZahlsPluginEnv> = [
  "ZAHLS_API_BASE_URL",
  "ZAHLS_ENABLED_PSPS",
  "PAYREXX_API_BASE_URL",
  "PAYREXX_ENABLED_PSPS",
]

/** Nur ein alter Name ohne gesetzten Nachfolger ist ein Fehler; daneben ist er bloss ein Rest. */
export function veralteteZahlsEnvNamen(env: ZahlsPluginEnv): string[] {
  return ZAHLS_ENV_UMBENENNUNGEN.filter(
    ({ alt, neu }) => env[alt]?.trim() && !env[neu]?.trim()
  ).map(({ alt }) => alt)
}

/** Nennt nur Namen, nie Werte. */
export function zahlsEnvHinweise(env: ZahlsPluginEnv): string[] {
  const hinweise: string[] = []

  for (const { alt, neu, seit, wert } of ZAHLS_ENV_UMBENENNUNGEN) {
    if (!env[alt]?.trim()) continue
    if (env[neu]?.trim()) {
      hinweise.push(
        `${alt} ist gesetzt, wird aber seit ${seit} nicht mehr gelesen — ` +
          `${neu} gilt. Die alte Zeile kann aus der .env weg.`
      )
    } else {
      hinweise.push(
        `${alt} wurde am ${seit} in ${neu} umbenannt (offizielles Plugin) — ` +
          `Zeile in der .env umbenennen, ${wert}. Solange ${neu} leer ` +
          `ist, wird der zahls.ch-Provider nicht registriert.`
      )
    }
  }

  for (const alt of ZAHLS_ENV_OHNE_FUNKTION) {
    if (env[alt]?.trim()) {
      hinweise.push(
        `${alt} ist gesetzt, hat seit 03.09.2026 aber keine Funktion mehr ` +
          `(offizielles Plugin) — Zeile aus der .env entfernen.`
      )
    }
  }

  return hinweise
}

/**
 * Das Plugin kann keine Query an die Rücksprung-Adressen hängen (eine statische URL pro Provider).
 * Massgeblich für den Zahlungsstatus ist der Webhook, nie der Redirect.
 */
export function buildZahlsProviderOptions(env: ZahlsPluginEnv) {
  const storeUrl = publicUrl("STORE_URL", env)
  return {
    apiKey: env.ZAHLS_API_KEY,
    instance: env.ZAHLS_INSTANCE,
    webhookSecret: env.ZAHLS_WEBHOOK_SECRET,
    successRedirectUrl: env.ZAHLS_SUCCESS_URL || `${storeUrl}/checkout/success`,
    failedRedirectUrl: env.ZAHLS_FAILED_URL || `${storeUrl}/checkout/failed`,
    cancelRedirectUrl: env.ZAHLS_CANCEL_URL || `${storeUrl}/checkout/cancel`,
  }
}
