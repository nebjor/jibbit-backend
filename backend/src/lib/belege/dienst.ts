/**
 * Ablauf der Beleg-Inbox: hochladen → erkennen → Entwurf → prüfen →
 * bestätigen (oder verwerfen). Wird von den Routen unter
 * src/api/admin/belege/ benutzt.
 */
import { createHash } from "node:crypto"

import {
  alleBelege,
  belegVerzeichnis,
  dateityp,
  istHeic,
  leseBeleg,
  loescheEntwurf,
  mitSperre,
  neueBelegId,
  schreibeBeleg,
  speichereOriginal,
} from "./ablage"
import { erkenneBeleg, type ErkennungsHelfer } from "./erkennen"
import { heuteZuerich, kannBestaetigen, pruefeBeleg, pruefeDuplikate, warnungsTexte } from "./pruefungen"

export { heuteZuerich }
import type { Beleg, BelegDaten, Pruefung } from "./typen"

export const MAX_DATEI_BYTES = 15 * 1024 * 1024

export class BelegFehler extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 413 | 422 = 422,
    readonly beleg_id?: string
  ) {
    super(message)
  }
}

/**
 * pruefungen: alle Meldungen (Duplikate + Plausibilität).
 * duplikate: nur der Abgleich mit anderen Belegen — das Formular rechnet die
 * übrigen Prüfungen live selbst und braucht vom Server nur diesen Teil.
 */
export type BelegAntwort = { beleg: Beleg; pruefungen: Pruefung[]; duplikate: Pruefung[] }

export class BelegDienst {
  constructor(
    private readonly dir: string = belegVerzeichnis(),
    private readonly helfer?: ErkennungsHelfer,
    private readonly jetzt: () => Date = () => new Date()
  ) {}

  private async pruefe(beleg: Beleg, daten: BelegDaten = beleg.daten): Promise<Omit<BelegAntwort, "beleg">> {
    const andere = (await alleBelege(this.dir)).map((b) => ({ id: b.id, sha256: b.datei.sha256, daten: b.daten }))
    const duplikate = pruefeDuplikate(daten, { id: beleg.id, sha256: beleg.datei.sha256 }, andere)
    return {
      duplikate,
      pruefungen: [...duplikate, ...pruefeBeleg(daten, { heute: heuteZuerich(this.jetzt()), qr: beleg.erkennung.qr })],
    }
  }

  async liste(): Promise<Beleg[]> {
    return alleBelege(this.dir)
  }

  async details(id: string): Promise<BelegAntwort> {
    const beleg = await leseBeleg(this.dir, id)
    if (!beleg) throw new BelegFehler("Beleg nicht gefunden.", 404)
    return { beleg, ...(await this.pruefe(beleg)) }
  }

  async hochladen(datei: { name: string; inhalt: Buffer }, benutzer: string | null): Promise<BelegAntwort> {
    if (datei.inhalt.length === 0) throw new BelegFehler("Die Datei ist leer.", 400)
    if (datei.inhalt.length > MAX_DATEI_BYTES)
      throw new BelegFehler(`Die Datei ist grösser als ${MAX_DATEI_BYTES / 1024 / 1024} MB.`, 413)
    const mime = dateityp(datei.inhalt)
    if (!mime) {
      throw new BelegFehler(
        istHeic(datei.inhalt)
          ? "HEIC-Fotos werden nicht unterstützt. Am iPhone unter Einstellungen → Kamera → Formate «Maximale Kompatibilität» wählen oder das Foto als JPEG teilen."
          : "Nur PDF, JPEG, PNG oder WebP.",
        400
      )
    }
    const sha256 = createHash("sha256").update(datei.inhalt).digest("hex")

    // Erkennung ausserhalb der Sperre (kann ein paar Sekunden dauern).
    const erkennung = await erkenneBeleg(datei.inhalt, mime, this.helfer)

    return mitSperre(async () => {
      const doppelt = (await alleBelege(this.dir)).find((b) => b.datei.sha256 === sha256)
      if (doppelt) throw new BelegFehler(`Diese Datei ist schon erfasst (${doppelt.id}).`, 409, doppelt.id)
      await speichereOriginal(this.dir, sha256, mime, datei.inhalt)
      const jetzt = this.jetzt()
      const beleg: Beleg = {
        version: 1,
        id: neueBelegId(jetzt),
        status: "entwurf",
        datei: { name: datei.name.slice(0, 200), mime, groesse: datei.inhalt.length, sha256 },
        hochgeladen_am: jetzt.toISOString(),
        hochgeladen_von: benutzer,
        erkennung,
        daten: erkennung.daten,
        bestaetigt_am: null,
        bestaetigt_von: null,
        akzeptierte_warnungen: [],
      }
      await schreibeBeleg(this.dir, beleg)
      return { beleg, ...(await this.pruefe(beleg)) }
    })
  }

  private async entwurf(id: string): Promise<Beleg> {
    const beleg = await leseBeleg(this.dir, id)
    if (!beleg) throw new BelegFehler("Beleg nicht gefunden.", 404)
    if (beleg.status !== "entwurf") throw new BelegFehler("Der Beleg ist schon bestätigt und kann nicht mehr geändert werden.", 409)
    return beleg
  }

  async speichern(id: string, daten: BelegDaten): Promise<BelegAntwort> {
    return mitSperre(async () => {
      const beleg = { ...(await this.entwurf(id)), daten }
      await schreibeBeleg(this.dir, beleg)
      return { beleg, ...(await this.pruefe(beleg)) }
    })
  }

  /**
   * Bestätigen: Fehler sperren. Warnungen müssen ausdrücklich akzeptiert
   * sein, und zwar genau die, die jetzt bestehen (nicht ältere).
   */
  async bestaetigen(
    id: string,
    daten: BelegDaten,
    akzeptierteWarnungen: string[],
    benutzer: string | null
  ): Promise<BelegAntwort> {
    return mitSperre(async () => {
      const beleg = await this.entwurf(id)
      const { pruefungen, duplikate } = await this.pruefe(beleg, daten)
      if (!kannBestaetigen(pruefungen))
        throw new BelegFehler("Der Beleg hat noch Fehler und kann nicht bestätigt werden.", 422)
      const warnungen = warnungsTexte(pruefungen)
      const offen = warnungen.filter((w) => !akzeptierteWarnungen.includes(w))
      if (offen.length) throw new BelegFehler(`Bitte die Warnungen bestätigen: ${offen.join(" ")}`, 422)
      const bestaetigt: Beleg = {
        ...beleg,
        daten,
        status: "bestaetigt",
        bestaetigt_am: this.jetzt().toISOString(),
        bestaetigt_von: benutzer,
        akzeptierte_warnungen: warnungen,
      }
      await schreibeBeleg(this.dir, bestaetigt)
      return { beleg: bestaetigt, pruefungen, duplikate }
    })
  }

  async verwerfen(id: string): Promise<void> {
    await mitSperre(async () => {
      await this.entwurf(id)
      await loescheEntwurf(this.dir, id)
    })
  }

  dateiVerzeichnis(): string {
    return this.dir
  }
}
