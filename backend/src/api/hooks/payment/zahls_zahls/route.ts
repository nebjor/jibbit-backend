/**
 * GET /hooks/payment/zahls_zahls
 * zahls.ch prüft die Webhook-Adresse mit einem GET, bevor es sie annimmt; Medusas eingebaute Route
 * kennt nur POST und antwortete mit 404.
 * Hier nie einen POST ergänzen: Er würde die Verarbeitung durch das Plugin samt Signaturprüfung
 * ersetzen. So fällt ein POST auf Medusas Route durch.
 * Die Antwort sagt bewusst nichts über den Zustand, die Adresse ist öffentlich.
 */

import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

export const GET = async (_req: MedusaRequest, res: MedusaResponse) => {
  res.status(200).json({ status: "ok", accepts: "POST" })
}
