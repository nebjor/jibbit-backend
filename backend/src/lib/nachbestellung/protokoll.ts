/**
 * Protokoll der Nachbestellungen — eine Zeile JSON je Versuch (JSONL).
 *
 * Bewusst eine Datei und keine Tabelle: keine Migration, und das Protokoll
 * liegt im selben, gesicherten Volume wie die Buchhaltungs-Schnappschüsse
 * (docker-compose: NACHBESTELLUNG_DIR=/app/buchhaltung/nachbestellungen —
 * NICHT unter /app/static, das wird öffentlich ausgeliefert).
 *
 * Es steht drin, was bestellt wurde, von wem und mit welchem Ergebnis —
 * niemals Zugangsdaten oder Sitzungs-Cookies.
 */
import { appendFile, mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { LieferantId, Position, Waehrung } from "./typen"

export type ProtokollStatus = "bestellt" | "probelauf" | "fehler" | "unklar"

export type ProtokollEintrag = {
  zeit: string
  beleg_id: string
  lieferant: LieferantId
  positionen: Position[]
  gesamt: number
  waehrung: Waehrung
  status: ProtokollStatus
  bestellnummer?: string
  fehler?: string
  /** Medusa-Admin-Benutzer, der bestätigt hat. */
  benutzer?: string
  product_id?: string
}

export function protokollDatei(env: NodeJS.ProcessEnv = process.env): string {
  const dir =
    env.NACHBESTELLUNG_DIR?.trim() ||
    join(env.BUCHHALTUNG_DIR?.trim() || join(process.cwd(), "buchhaltung"), "nachbestellungen")
  return join(dir, "protokoll.jsonl")
}

export async function schreibeProtokoll(
  eintrag: ProtokollEintrag,
  datei = protokollDatei()
): Promise<void> {
  await mkdir(join(datei, ".."), { recursive: true })
  await appendFile(datei, JSON.stringify(eintrag) + "\n", "utf8")
}

/** Neueste zuerst; kaputte Zeilen werden übersprungen. */
export async function leseProtokoll(
  filter: { artikelnummer?: string; limit?: number } = {},
  datei = protokollDatei()
): Promise<ProtokollEintrag[]> {
  let text: string
  try {
    text = await readFile(datei, "utf8")
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return []
    }
    throw e
  }
  const eintraege: ProtokollEintrag[] = []
  for (const zeile of text.split("\n").reverse()) {
    if (!zeile.trim()) {
      continue
    }
    try {
      const e = JSON.parse(zeile) as ProtokollEintrag
      if (
        filter.artikelnummer &&
        !e.positionen.some(
          (p) => p.artikelnummer.toLowerCase() === filter.artikelnummer!.toLowerCase()
        )
      ) {
        continue
      }
      eintraege.push(e)
      if (eintraege.length >= (filter.limit ?? 50)) {
        break
      }
    } catch {
      // kaputte Zeile (z.B. abgebrochener Schreibvorgang) — überspringen
    }
  }
  return eintraege
}

export async function belegBenutzt(belegId: string, datei = protokollDatei()): Promise<boolean> {
  try {
    return (await readFile(datei, "utf8")).includes(`"beleg_id":"${belegId}"`)
  } catch {
    return false
  }
}
