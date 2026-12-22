/**
 * Notausgang: entfernt die 2FA eines Admins, wenn Handy und Notfall-Codes weg
 * sind. Ablauf und was danach zu tun ist: docs/admin-2fa.md, «Notfall».
 *
 *   docker compose exec medusa npx medusa exec ./src/scripts/admin-2fa-zuruecksetzen.js schreiben email=<adresse>
 *
 * Ohne `schreiben` nur ein Probelauf.
 */
import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import { MFA_WAR_AKTIV } from "../lib/admin-mfa"
import { applyHint, parseScriptArgs, resolveRunMode } from "./script-args"

export default async function admin2faZuruecksetzen({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const opts = parseScriptArgs(args)
  const mode = resolveRunMode(opts, { values: ["email"] }, logger)
  if (!mode) {
    return
  }
  const email = opts.value("email")
  if (!email) {
    logger.error("ABBRUCH — es fehlt: email=<Adresse des Admins>")
    return
  }

  const auth = container.resolve(Modules.AUTH)
  const [user] = await container.resolve(Modules.USER).listUsers({ email })
  const [konto] = user
    ? await auth.listAuthIdentities({ app_metadata: { user_id: user.id } } as never)
    : []
  if (!konto) {
    logger.error("ABBRUCH — kein Admin mit dieser Adresse gefunden, nichts geändert.")
    return
  }

  const faktoren = await auth.listAuthMfa({
    auth_identity_id: konto.id,
    status: ["enabled", "pending"],
  })
  logger.info(`Admin gefunden, eingerichtete oder angefangene Faktoren: ${faktoren.length}`)
  if (mode.dryRun) {
    logger.info(applyHint(args))
    return
  }

  // Direkt in der Datenbank: das Auth-Modul schaltet einen aktiven Faktor nur
  // gegen einen gültigen Code ab, und genau der fehlt hier.
  await container.resolve(ContainerRegistrationKeys.PG_CONNECTION).transaction(async (trx) => {
    await trx("auth_mfa_factor")
      .where({ auth_identity_id: konto.id })
      .whereNot({ status: "disabled" })
      .update({ status: "disabled", updated_at: trx.fn.now() })
    await trx("auth_mfa_recovery_code").where({ auth_identity_id: konto.id }).delete()
    await trx.raw("update auth_identity set app_metadata = app_metadata - ? where id = ?", [
      MFA_WAR_AKTIV,
      konto.id,
    ])
  })

  logger.info(
    "2FA entfernt. Bis zur neuen Einrichtung genügt das Passwort, um eine neue 2FA zu setzen: " +
      "jetzt sofort anmelden und im Profil einrichten."
  )
}
