/**
 * Pflicht-2FA für den Admin, siehe docs/admin-2fa.md.
 *
 * Medusa prüft den zweiten Faktor nur bei Konten, die einen haben, und glaubt
 * dabei dem Token. Hier zählt der Stand in der Datenbank: ohne aktiven Faktor
 * oder ohne eigene bestandene Prüfung bleibt `/admin` zu.
 */
import type {
  AuthenticatedMedusaRequest,
  MedusaNextFunction,
  MedusaResponse,
} from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"

import { createRateLimiter } from "./rate-limit"

/** So lange gilt eine bestandene Prüfung, auch wenn das Token länger lebt. */
export const ADMIN_SITZUNG_MS = 4 * 60 * 60 * 1000

/** Merker in `auth_identity.app_metadata`: Konto hatte schon einmal 2FA. */
export const MFA_WAR_AKTIV = "mfa_war_aktiv"

export const MELDUNG_2FA_NOETIG =
  "Zwei-Faktor-Anmeldung nötig. Bitte neu anmelden oder die 2FA im Profil einrichten."
export const MELDUNG_2FA_ABGESCHALTET =
  "Die Zwei-Faktor-Anmeldung wurde abgeschaltet und nicht neu eingerichtet. " +
  "Dieses Konto lässt sich nur noch auf dem Server freigeben (docs/admin-2fa.md, «Notfall»)."

/**
 * Pro Konto, zählt auch richtige Codes. Medusas eigene Grenze pro Konto beginnt
 * nach jedem richtigen Code wieder bei null.
 */
const codeVersuche = createRateLimiter({ max: 10, windowMs: 15 * 60 * 1000 })

type Kontext = AuthenticatedMedusaRequest["auth_context"] & {
  /** Nur in der Sitzung, nie im Token: hier wurde das Passwort selbst geändert. */
  passwort_geaendert_am?: string
}

type Stand = {
  faktorAktiv: boolean
  /** In dieser Sitzung bestanden, und seither hat sich am Konto nichts geändert. */
  bestanden: boolean
  warAktiv: boolean
  appMetadata: Record<string, unknown>
}

/** `null`: kein Admin-Benutzer, oder das Konto gibt es nicht mehr. */
async function ladeStand(
  req: AuthenticatedMedusaRequest,
  kontext: Kontext | undefined
): Promise<Stand | null> {
  if (kontext?.actor_type !== "user" || !kontext.actor_id || !kontext.auth_identity_id) {
    return null
  }

  const auth = req.scope.resolve(Modules.AUTH)
  const [[konto], [faktor]] = await Promise.all([
    auth.listAuthIdentities(
      { id: [kontext.auth_identity_id] },
      { relations: ["provider_identities"] }
    ),
    auth.listAuthMfa({ auth_identity_id: kontext.auth_identity_id, status: "enabled" }),
  ])
  if (konto?.app_metadata?.user_id !== kontext.actor_id) {
    return null
  }

  // Ältere Sitzungen und Token fallen weg, sobald sich das Passwort ändert oder
  // ein neuer Faktor da ist. Beim Faktor nicht `updated_at`: das setzt Medusa bei
  // jedem richtigen Code neu, eine zweite Anmeldung beendete sonst die erste.
  const zuletztGeaendert = [
    ...(faktor ? [(faktor as { created_at?: string | Date }).created_at] : []),
    ...(konto.provider_identities ?? []).map((p) => (p as { updated_at?: string | Date }).updated_at),
  ].map((zeit) => new Date(zeit ?? NaN).getTime())
  const bestandenAm = Date.parse(kontext.mfa_challenge_completed_at ?? "")

  // Der eigene Passwortwechsel beendet die eigene Sitzung nicht. Die Frist zählt
  // trotzdem weiter ab dem letzten Code.
  const gueltigSeit = Math.max(bestandenAm, Date.parse(kontext.passwort_geaendert_am ?? "") || 0)

  return {
    faktorAktiv: !!faktor,
    bestanden:
      Date.now() - bestandenAm <= ADMIN_SITZUNG_MS &&
      zuletztGeaendert.every((zeit) => gueltigSeit >= zeit),
    warAktiv: konto.app_metadata?.[MFA_WAR_AKTIV] === true,
    appMetadata: konto.app_metadata ?? {},
  }
}

function ablehnen(res: MedusaResponse, status: 401 | 403 | 429, message: string) {
  const type = { 401: "unauthorized", 403: "not_allowed", 429: "too_many_requests" }[status]
  res.status(status).json({ type, message })
}

/**
 * Buchstabengenau verglichen: eine andere Schreibweise desselben Pfads ist
 * keine Ausnahme und fällt unter die Sperre.
 */
function istOeffentlich(req: AuthenticatedMedusaRequest): boolean {
  return (
    `${req.method} ${req.originalUrl}` === "GET /admin/feature-flags" ||
    `${req.method} ${req.originalUrl.split("?")[0]}` === "POST /admin/invites/accept"
  )
}

/**
 * Ohne diese Aufrufe zeigt das Dashboard die Profilseite nicht an, auf der die
 * 2FA eingerichtet wird. Mit Query liesse sich mehr abfragen.
 */
const FUER_EINRICHTUNG = ["GET /admin/users/me", "GET /admin/modules"]

/** Sperre vor allem unter `/admin`. */
export async function verlangeZweitenFaktor(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  // Geheime API-Schlüssel prüft Medusa selbst; anlegen kann sie nur, wer hier durchkommt.
  if (istOeffentlich(req) || req.auth_context?.actor_type === "api-key") {
    return next()
  }

  const stand = await ladeStand(req, req.auth_context)
  if (stand?.faktorAktiv && stand.bestanden) {
    return next()
  }

  if (
    stand &&
    !stand.faktorAktiv &&
    FUER_EINRICHTUNG.includes(`${req.method} ${req.originalUrl}`)
  ) {
    return next()
  }

  ablehnen(res, 401, MELDUNG_2FA_NOETIG)
}

/**
 * Sperre vor `/auth/mfa`: Ein Passwort allein darf einen Faktor nur einrichten,
 * wenn das Konto noch nie einen hatte.
 */
export async function schuetzeMfaVerwaltung(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const kontext = req.auth_context

  if ((req.body as { code?: unknown } | undefined)?.code !== undefined) {
    const { allowed, retryAfterSeconds } = codeVersuche.check(kontext?.auth_identity_id)
    if (!allowed) {
      res.setHeader("Retry-After", String(retryAfterSeconds))
      const minuten = Math.ceil(retryAfterSeconds / 60)
      return ablehnen(res, 429, `Zu viele Versuche. Bitte in ${minuten} Min. noch einmal.`)
    }
  }

  // Der zweite Schritt der Anmeldung selbst.
  if (/^\/challenges\/[^/]+\/verify\/?$/i.test(req.path)) {
    return next()
  }

  const stand = await ladeStand(req, kontext)
  if (!stand) {
    return ablehnen(res, 401, MELDUNG_2FA_NOETIG)
  }
  if (!stand.bestanden && stand.faktorAktiv) {
    return ablehnen(res, 401, MELDUNG_2FA_NOETIG)
  }
  if (!stand.bestanden && stand.warAktiv) {
    return ablehnen(res, 403, MELDUNG_2FA_ABGESCHALTET)
  }

  if (req.method === "DELETE" && stand.faktorAktiv) {
    await req.scope.resolve(Modules.AUTH).updateAuthIdentities({
      id: kontext.auth_identity_id,
      app_metadata: { ...stand.appMetadata, [MFA_WAR_AKTIV]: true },
    })
  }
  if (!stand.faktorAktiv) {
    schalteSitzungNachEinrichtungFrei(req, res)
  }
  next()
}

/**
 * Der Code beim Einrichten beweist den Faktor genauso wie einer beim Anmelden.
 * Ohne das müsste sich der Admin gleich nach dem Einrichten neu anmelden.
 */
function schalteSitzungNachEinrichtungFrei(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const json = res.json.bind(res)
  res.json = (body: any) => {
    const sitzung = (req.session as { auth_context?: Kontext } | undefined)?.auth_context
    const faktor = body?.mfa_factor
    if (faktor?.status === "enabled" && faktor.auth_identity_id === sitzung?.auth_identity_id) {
      Object.assign(sitzung!, {
        mfa_enabled: true,
        mfa_challenge_completed_at: new Date().toISOString(),
      })
    }
    return json(body)
  }
}

/**
 * Nach dem Passwortwechsel aufrufen. Alle anderen Sitzungen und Token beendet
 * `ladeStand`. Diese hier geht unter neuer Kennung weiter, damit auch eine
 * Kopie ihres Cookies nichts mehr nützt.
 */
export async function behalteEigeneSitzung(req: AuthenticatedMedusaRequest) {
  const kontext = req.session?.auth_context as Kontext | undefined
  // Mit Token statt Cookie gibt es keine Sitzung, die bleiben könnte.
  if (!kontext || kontext.auth_identity_id !== req.auth_context.auth_identity_id) return

  await new Promise<void>((fertig, fehler) =>
    req.session.regenerate((e?: Error) => (e ? fehler(e) : fertig()))
  )
  const jetzt = new Date()
  req.session.auth_context = {
    ...kontext,
    passwort_geaendert_am: jetzt.toISOString(),
    // Medusa selbst beendet Sitzungen, deren `iat` älter ist als das Passwort.
    iat: Math.floor(jetzt.getTime() / 1000),
  } as Kontext
}
