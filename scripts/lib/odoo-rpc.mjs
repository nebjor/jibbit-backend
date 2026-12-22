import { writeFile, mkdir, chmod } from "node:fs/promises"
import { join } from "node:path"

/**
 * Der API-Schlüssel kommt aus Odoo: Profil → Konto-Sicherheit → Neuer API-Schlüssel. Bei Odoo
 * Online funktioniert das Passwort nicht.
 */
export function odooConfigFromEnv(env = process.env) {
  const url = (env.ODOO_URL ?? "").replace(/\/+$/, "")
  const db = env.ODOO_DB
  const user = env.ODOO_USER
  const key = env.ODOO_API_KEY ?? env.ODOO_PASSWORD

  if (!url || !db || !user || !key) {
    throw new Error(
      "Fehlende Konfiguration. Benötigt: ODOO_URL, ODOO_DB, ODOO_USER, ODOO_API_KEY"
    )
  }

  return { url, db, user, key }
}

export function createClient({ url, db, user, key }) {
  let rpcId = 0
  let uid = null

  async function rpc(service, method, args) {
    const res = await fetch(`${url}/jsonrpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "call",
        params: { service, method, args },
        id: ++rpcId,
      }),
    })

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText} von ${url}/jsonrpc`)
    }

    const body = await res.json()

    if (body.error) {
      const d = body.error.data ?? {}
      throw new Error(`Odoo: ${d.message ?? body.error.message} (${d.name ?? "?"})`)
    }

    return body.result
  }

  async function login() {
    uid = await rpc("common", "login", [db, user, key])
    if (!uid) {
      throw new Error(
        "Login abgelehnt. Bei Odoo Online muss ein API-Schlüssel statt des Passworts verwendet werden."
      )
    }
    return uid
  }

  function kw(model, method, args = [], kwargs = {}) {
    return rpc("object", "execute_kw", [db, uid, key, model, method, args, kwargs])
  }

  /**
   * Ein einziges Feld, das es in dieser Odoo-Version nicht gibt, bricht den ganzen search_read ab.
   */
  async function existingFields(model, wanted) {
    const all = await kw(model, "fields_get", [[], ["type"]])
    const have = new Set(Object.keys(all))
    const missing = wanted.filter((f) => !have.has(f))
    if (missing.length) {
      console.warn(`  ! ${model}: Felder nicht vorhanden, übersprungen: ${missing.join(", ")}`)
    }
    return wanted.filter((f) => have.has(f))
  }

  return {
    rpc,
    login,
    kw,
    existingFields,
    get uid() {
      return uid
    },
  }
}

/** Odoo liefert many2one als [id, "Anzeigename"]. */
export const idOf = (v) => (Array.isArray(v) ? v[0] : v || null)

export const nameOf = (v) => (Array.isArray(v) ? v[1] : null)

export const chunk = (arr, n) =>
  Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n))

export function toCsv(rows, fields, separator = ";") {
  const esc = (v) => {
    if (v === null || v === undefined || v === false) return ""
    const s = Array.isArray(v) ? `${v[0]}: ${v[1]}` : String(v)
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [
    fields.join(separator),
    ...rows.map((r) => fields.map((f) => esc(r[f])).join(separator)),
  ].join("\n")
}

/**
 * `personal`: Dateien mit Personendaten bekommen 0600, damit andere Benutzer des Rechners sie nicht
 * lesen können.
 */
export async function writeOut(outDir, name, data, { personal = false } = {}) {
  await mkdir(outDir, { recursive: true })
  const path = join(outDir, name)
  await writeFile(path, typeof data === "string" ? data : JSON.stringify(data, null, 2))
  if (personal) {
    await chmod(path, 0o600)
  }
  console.log(`  → ${path}${personal ? "  (Personendaten, 0600)" : ""}`)
  return path
}

/** Odoo liefert `country_id` mit übersetztem Namen, Medusa will den ISO-Code. */
export async function loadCountryCodes(client) {
  const rows = await client.kw("res.country", "search_read", [[], ["id", "code"]])
  return new Map(rows.map((r) => [r.id, (r.code || "").toUpperCase() || null]))
}

export async function loadStateCodes(client) {
  const rows = await client.kw("res.country.state", "search_read", [[], ["id", "code"]])
  return new Map(rows.map((r) => [r.id, r.code || null]))
}
