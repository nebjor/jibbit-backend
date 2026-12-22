import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"

import { EMAILPASS, ilikeMuster, normalisiereEmail, pruefeEmail } from "../../../../../lib/kunden-email"
import { createRateLimiter } from "../../../../../lib/rate-limit"
import { aendereAdminEmailWorkflow } from "../../../../../workflows/admin-email/aendere-admin-email"
import { PostAdminEmailBody } from "./validators"

const versuche = createRateLimiter({ max: 10, windowMs: 15 * 60 * 1000 })

/**
 * POST /admin/users/me/email: die eigene Login-Adresse ändern, siehe
 * docs/admin-email-aendern.md. Das Passwort ist nötig, damit eine offen
 * gelassene Sitzung nicht reicht, um das Konto zu übernehmen.
 */
export async function POST(
  req: AuthenticatedMedusaRequest<PostAdminEmailBody>,
  res: MedusaResponse
) {
  const { actor_id: userId, auth_identity_id: kontoId } = req.auth_context
  const ablehnen = (meldung: string) => {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, meldung)
  }

  const { allowed, retryAfterSeconds } = versuche.check(kontoId)
  if (!allowed) {
    res.setHeader("Retry-After", String(retryAfterSeconds))
    const minuten = Math.ceil(retryAfterSeconds / 60)
    res.status(429).json({
      type: "too_many_requests",
      message: `Zu viele Versuche. Bitte in ${minuten} Min. noch einmal.`,
    })
    return
  }

  const neu = normalisiereEmail(req.validatedBody.email)
  const fehler = pruefeEmail(neu)
  if (fehler.length) ablehnen(fehler.join(" "))

  const auth = req.scope.resolve(Modules.AUTH)
  const [konto] = await auth.listAuthIdentities(
    { id: [kontoId] },
    { relations: ["provider_identities"] }
  )
  const anmeldung = konto?.provider_identities?.find((p) => p.provider === EMAILPASS)
  if (!anmeldung) {
    return ablehnen("Dieses Konto hat keine Anmeldung mit E-Mail und Passwort.")
  }

  const { success } = await auth.authenticate(EMAILPASS, {
    body: { email: anmeldung.entity_id, password: req.validatedBody.password },
  } as any)
  if (!success) ablehnen("Das Passwort stimmt nicht.")

  if (anmeldung.entity_id === neu) ablehnen("Das ist bereits deine Adresse.")

  // Ältere Adressen können gross geschrieben sein, der Unique-Index vergleicht genau.
  const gleich = { $ilike: ilikeMuster(neu) }
  const [benutzer, anmeldungen] = await Promise.all([
    req.scope.resolve(Modules.USER).listUsers({ email: gleich } as any),
    auth.listProviderIdentities({ entity_id: gleich, provider: EMAILPASS } as any),
  ])
  if (benutzer.some((b) => b.id !== userId)) {
    ablehnen("Diese Adresse gehört schon einem anderen Admin.")
  }
  if (anmeldungen.some((a) => a.id !== anmeldung.id)) {
    ablehnen(
      "Mit dieser Adresse gibt es schon eine Anmeldung, zum Beispiel ein Kundenkonto im Shop. " +
        "Bitte eine andere nehmen."
    )
  }

  await aendereAdminEmailWorkflow(req.scope).run({
    input: { user_id: userId, anmeldung_id: anmeldung.id!, neu },
  })

  // Ohne Adressen: Personendaten gehören nicht ins Log.
  req.scope
    .resolve(ContainerRegistrationKeys.LOGGER)
    .info(`[admin-email] Admin ${userId} hat die eigene Login-Adresse geändert.`)

  res.json({ email: neu })
}
