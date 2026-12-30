/**
 * Ablage der Belege als Dateien (wie die Lager-Schnappschüsse, siehe
 * buchhaltung-snapshots.ts: kein eigenes Datenmodul mit Migrationen).
 *
 *   <BUCHHALTUNG_DIR>/belege/dateien/<sha256>.<ext>   Original, unverändert
 *   <BUCHHALTUNG_DIR>/belege/daten/<id>.json          erkannte + bestätigte Daten
 *
 * Originale werden nie überschrieben (Flag «wx»). Bestätigte Belege werden
 * nicht mehr verändert oder gelöscht (Aufbewahrungspflicht 10 Jahre).
 * Nur Entwürfe dürfen verworfen werden; dann verschwindet auch das Original,
 * sofern kein anderer Beleg darauf zeigt.
 * NICHT unter /app/static ablegen: das liefert Medusa öffentlich aus.
 */
import { randomBytes } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { Beleg } from "./typen"

export const BELEG_ID = /^beleg-\d{8}-\d{6}-[0-9a-f]{6}$/

export function belegVerzeichnis(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.BUCHHALTUNG_DIR || join(process.cwd(), "buchhaltung"), "belege")
}

const ENDUNG: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
}

/** Dateityp an den ersten Bytes erkennen (die Angabe des Browsers zählt nicht). */
export function dateityp(b: Buffer): keyof typeof ENDUNG | null {
  if (b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf"
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg"
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png"
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP")
    return "image/webp"
  return null
}

export function istHeic(b: Buffer): boolean {
  return b.subarray(4, 12).toString("latin1").startsWith("ftyphei") || b.subarray(4, 12).toString("latin1") === "ftypmif1"
}

export function neueBelegId(jetzt: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0")
  const datum = `${jetzt.getUTCFullYear()}${p(jetzt.getUTCMonth() + 1)}${p(jetzt.getUTCDate())}`
  const zeit = `${p(jetzt.getUTCHours())}${p(jetzt.getUTCMinutes())}${p(jetzt.getUTCSeconds())}`
  return `beleg-${datum}-${zeit}-${randomBytes(3).toString("hex")}`
}

function dateiName(sha256: string, mime: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256) || !ENDUNG[mime]) throw new Error("Ungültige Datei-Angabe.")
  return `${sha256}.${ENDUNG[mime]}`
}

export function dateiPfad(dir: string, beleg: Pick<Beleg, "datei">): string {
  return join(dir, "dateien", dateiName(beleg.datei.sha256, beleg.datei.mime))
}

export async function speichereOriginal(dir: string, sha256: string, mime: string, inhalt: Buffer) {
  await mkdir(join(dir, "dateien"), { recursive: true })
  try {
    await writeFile(join(dir, "dateien", dateiName(sha256, mime)), inhalt, { flag: "wx" })
  } catch (e) {
    // Gleicher Hash = gleicher Inhalt: schon vorhanden ist in Ordnung.
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
  }
}

export async function schreibeBeleg(dir: string, beleg: Beleg) {
  if (!BELEG_ID.test(beleg.id)) throw new Error("Ungültige Beleg-ID.")
  await mkdir(join(dir, "daten"), { recursive: true })
  const ziel = join(dir, "daten", `${beleg.id}.json`)
  const temp = `${ziel}.${randomBytes(4).toString("hex")}.tmp`
  await writeFile(temp, JSON.stringify(beleg, null, 2), { flag: "wx" })
  await rename(temp, ziel)
}

export async function leseBeleg(dir: string, id: string): Promise<Beleg | null> {
  if (!BELEG_ID.test(id)) return null
  try {
    return JSON.parse(await readFile(join(dir, "daten", `${id}.json`), "utf8")) as Beleg
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null
    throw e
  }
}

export async function alleBelege(dir: string): Promise<Beleg[]> {
  let namen: string[]
  try {
    namen = await readdir(join(dir, "daten"))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return []
    throw e
  }
  const belege: Beleg[] = []
  for (const n of namen) {
    const id = n.replace(/\.json$/, "")
    if (n.endsWith(".json") && BELEG_ID.test(id)) {
      const b = await leseBeleg(dir, id)
      if (b) belege.push(b)
    }
  }
  return belege.sort((a, b) => b.hochgeladen_am.localeCompare(a.hochgeladen_am))
}

/** Löscht einen Entwurf; bestätigte Belege sind unlöschbar. */
export async function loescheEntwurf(dir: string, id: string): Promise<boolean> {
  const beleg = await leseBeleg(dir, id)
  if (!beleg || beleg.status !== "entwurf") return false
  await rm(join(dir, "daten", `${id}.json`))
  const andere = (await alleBelege(dir)).some((b) => b.datei.sha256 === beleg.datei.sha256)
  if (!andere) await rm(dateiPfad(dir, beleg), { force: true })
  return true
}

let kette: Promise<unknown> = Promise.resolve()

/** Schreibvorgänge nacheinander, damit die Duplikatprüfung keine Lücke hat. */
export function mitSperre<T>(fn: () => Promise<T>): Promise<T> {
  const lauf = kette.then(fn, fn)
  kette = lauf.catch(() => undefined)
  return lauf
}
