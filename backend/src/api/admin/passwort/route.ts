import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"

import { behalteEigeneSitzung } from "../../../lib/admin-mfa"
import { createRateLimiter } from "../../../lib/rate-limit"
import type { PostPasswortBody } from "./validators"

const MIN_LAENGE = 8

/** Pro Konto: Eine offene Sitzung darf nicht zum Durchprobieren des Passworts taugen. */
const versuche = createRateLimiter({ max: 10, windowMs: 15 * 60 * 1000 })

/**
 * POST /admin/passwort: das eigene Passwort ändern. Den zweiten Faktor verlangt
 * schon die Sperre vor `/admin` (src/lib/admin-mfa.ts).
 */
export async function POST(
  req: AuthenticatedMedusaRequest<PostPasswortBody>,
  res: MedusaResponse
) {
  const { aktuelles_passwort, neues_passwort } = req.validatedBody
  const { actor_type, actor_id, auth_identity_id } = req.auth_context

  // Geheime API-Schlüssel kommen durch die Sperre, haben aber kein Passwort.
  if (actor_type !== "user") {
    throw new MedusaError(MedusaError.Types.FORBIDDEN, "Nur für angemeldete Personen.")
  }
  if (neues_passwort.length < MIN_LAENGE) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Das neue Passwort braucht mindestens ${MIN_LAENGE} Zeichen.`
    )
  }
  if (neues_passwort === aktuelles_passwort) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Das neue Passwort ist dasselbe wie das aktuelle.")
  }

  const { allowed, retryAfterSeconds } = versuche.check(auth_identity_id)
  if (!allowed) {
    res.setHeader("Retry-After", String(retryAfterSeconds))
    res.status(429).json({
      type: "too_many_requests",
      message: `Zu viele Versuche. Bitte in ${Math.ceil(retryAfterSeconds / 60)} Min. noch einmal.`,
    })
    return
  }

  const auth = req.scope.resolve(Modules.AUTH)
  // Nicht die Adresse des Benutzers: die kann von der Anmeldung abweichen.
  const [anmeldung] = await auth.listProviderIdentities({ auth_identity_id, provider: "emailpass" })
  if (!anmeldung) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Dieses Konto hat keine Anmeldung mit Passwort.")
  }

  const pruefung = await auth.authenticate("emailpass", {
    body: { email: anmeldung.entity_id, password: aktuelles_passwort },
  })
  if (!pruefung.success || pruefung.authIdentity?.id !== auth_identity_id) {
    // Nicht 401: das hiesse für das Dashboard «abgemeldet».
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Das aktuelle Passwort stimmt nicht.")
  }

  const { success, error } = await auth.updateProvider("emailpass", {
    entity_id: anmeldung.entity_id,
    password: neues_passwort,
  })
  if (!success) {
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `Passwort nicht geändert: ${error}`)
  }
  await behalteEigeneSitzung(req)

  req.scope
    .resolve(ContainerRegistrationKeys.LOGGER)
    .info(`[auth] Benutzer ${actor_id} hat sein Passwort geändert.`)
  res.json({ success: true })
}
