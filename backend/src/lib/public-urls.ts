/**
 * In Produktion bricht medusa-config.ts den Start ab, wenn eine Adresse fehlt oder auf die Maschine
 * selbst zeigt: Sonst landen Kunden nach dem Bezahlen auf localhost, und Bild-URLs in der Datenbank
 * lassen sich nachträglich nicht korrigieren.
 */

export type PublicUrlName = "STORE_URL" | "MEDUSA_BACKEND_URL"

type PublicUrlEnv = Partial<Record<PublicUrlName, string>>

const LOCAL_DEFAULTS: Record<PublicUrlName, string> = {
  STORE_URL: "http://localhost:8000",
  MEDUSA_BACKEND_URL: "http://localhost:9000",
}

/** `medusa` ist der Dienstname im docker-compose.yml. */
export const LOOPBACK_HOSTS: readonly string[] = [
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "[::1]",
  "medusa",
]

/** Ohne abschliessenden Schrägstrich. */
export function publicUrl(name: PublicUrlName, env: PublicUrlEnv = process.env): string {
  const value = env[name]?.trim() || LOCAL_DEFAULTS[name]
  return value.replace(/\/+$/, "")
}

export function publicUrlProblems(env: PublicUrlEnv = process.env): string[] {
  const problems: string[] = []
  for (const name of Object.keys(LOCAL_DEFAULTS) as PublicUrlName[]) {
    const raw = env[name]?.trim()
    if (!raw) {
      problems.push(`${name} ist nicht gesetzt.`)
      continue
    }
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      problems.push(`${name} ist keine gültige URL: "${raw}".`)
      continue
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      problems.push(`${name} muss http oder https sein: "${raw}".`)
      continue
    }
    const host = url.hostname.toLowerCase()
    if (LOOPBACK_HOSTS.includes(host) || host.endsWith(".localhost")) {
      problems.push(`${name} zeigt auf "${url.hostname}" und ist von aussen nicht erreichbar.`)
    }
  }
  return problems
}
