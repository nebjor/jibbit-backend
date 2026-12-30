/**
 * GET /admin/belege/:id/datei — Originaldatei zur Ansicht in der Vorschau.
 * Der Typ stammt aus der Prüfung beim Hochladen (nur PDF/JPEG/PNG/WebP).
 */
import { createReadStream } from "node:fs"

import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { dateiPfad } from "../../../../../lib/belege/ablage"
import { BelegDienst } from "../../../../../lib/belege/dienst"
import { sendeFehler } from "../../fehler"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const dienst = new BelegDienst()
  try {
    const { beleg } = await dienst.details(req.params.id)
    const name = beleg.datei.name.replace(/[^\w.\- ]/g, "_")
    res.setHeader("Content-Type", beleg.datei.mime)
    res.setHeader("Content-Length", String(beleg.datei.groesse))
    res.setHeader("Content-Disposition", `inline; filename="${name}"`)
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Cache-Control", "private, max-age=3600")
    createReadStream(dateiPfad(dienst.dateiVerzeichnis(), beleg))
      .on("error", () => res.status(404).end())
      .pipe(res)
  } catch (e) {
    sendeFehler(res, e)
  }
}
