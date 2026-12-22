import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createCustomerAccountWorkflow,
  generateResetPasswordTokenWorkflow,
  setAuthAppMetadataWorkflow,
} from "@medusajs/medusa/core-flows"
import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import {
  decideClaim,
  isOdooImport,
  odooPartnerIdOf,
  type ClaimDecision,
} from "../lib/odoo-login-claim"
import { applyHint, parseScriptArgs, resolveRunMode } from "./script-args"

/**
 * Macht aus Odoo importierte Kunden anmeldefähig: Ohne `provider_identity` antwortet «Passwort
 * vergessen» mit 201, verschickt aber nie eine Mail. Regeln: src/lib/odoo-login-claim.ts, Ablauf:
 * docs/odoo-datenmigration.md
 *   npx medusa exec ./src/scripts/prepare-odoo-logins.ts schreiben [kunden.json] [invite]
 * Ohne `schreiben` ein Probelauf, siehe script-args.ts. Ohne Datei gelten alle importierten Kunden
 * aus der Datenbank. Vor `invite` zuerst ohne laufen lassen und die Zeile «Konflikte» prüfen.
 * Wiederholbar.
 */

interface OdooCustomer {
  email?: string
  first_name?: string | null
  last_name?: string | null
  phone?: string | null
  company_name?: string | null
  odoo_partner_id?: number | string | null
  /** Ältere Exporte nannten das Feld so. */
  odoo_id?: number | string | null
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function odooId(row: OdooCustomer): string | null {
  const raw = row.odoo_partner_id ?? row.odoo_id
  return raw == null ? null : String(raw)
}

/**
 * Nur die Felder, die der Shop braucht (DSG): Odoo-Kontakte tragen oft Umsätze, Notizen und
 * Geburtsdaten.
 */
function toCustomerData(row: OdooCustomer) {
  const id = odooId(row)
  return {
    email: row.email!.trim().toLowerCase(),
    first_name: row.first_name?.trim() || undefined,
    last_name: row.last_name?.trim() || undefined,
    phone: row.phone?.trim() || undefined,
    company_name: row.company_name?.trim() || undefined,
    metadata: {
      // `source` setzt auch import-customers.ts. Beide Marker, damit beide Importwege dieselben
      // Filter treffen.
      source: "odoo",
      imported_from: "odoo",
      ...(id ? { odoo_partner_id: id } : {}),
    },
  }
}

/**
 * Wird gehasht abgelegt und vergessen, es existiert nirgends im Klartext. Es braucht ihn nur, damit
 * es eine Provider-Identität und damit einen Reset-Link gibt.
 */
function unguessablePassword(): string {
  return randomBytes(32).toString("base64url")
}

export default async function prepareOdooLogins({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const parsed = parseScriptArgs(args)

  const mode = resolveRunMode(parsed, { flags: ["invite"], file: ".json" }, logger)
  if (!mode) {
    return
  }
  const { dryRun } = mode

  const file = parsed.file(".json")
  const invite = parsed.flag("invite")

  const authService = container.resolve(Modules.AUTH)
  const customerService = container.resolve(Modules.CUSTOMER)

  let rows: OdooCustomer[]
  if (file) {
    const raw = JSON.parse(await readFile(file, "utf-8")) as unknown
    rows = Array.isArray(raw)
      ? raw
      : ((raw as { customers?: OdooCustomer[] })?.customers ?? [])
  } else {
    const alle = await customerService.listCustomers({}, { take: 100000 })
    rows = alle
      .filter((c) => isOdooImport(c.metadata as Record<string, unknown> | null))
      .map((c) => ({
        email: c.email ?? undefined,
        odoo_partner_id:
          odooPartnerIdOf(c.metadata as Record<string, unknown> | null) ?? undefined,
      }))
    logger.info(`[odoo] ${rows.length} importierte Kunden in der Datenbank gefunden.`)
  }

  if (!rows.length) {
    logger.error("Keine Kundendatensätze zu verarbeiten.")
    return
  }

  const counts: Record<ClaimDecision["action"], number> = {
    skip: 0,
    link: 0,
    claim: 0,
    create: 0,
    conflict: 0,
  }
  let failed = 0
  let ungueltig = 0
  const anmeldefaehig: string[] = []

  // Bewusst sequenziell: scrypt mit logN 15 kostet viel CPU und RAM; parallel überlebt der Prozess
  // auf der kleinen VPS das nicht.
  for (const row of rows) {
    const email = row.email?.trim().toLowerCase()
    if (!email || !EMAIL_RE.test(email)) {
      ungueltig++
      continue
    }

    try {
      const byEmail = await customerService.listCustomers(
        { email },
        { select: ["id", "has_account", "metadata"], take: 10 },
      )
      const id = odooId(row)

      // `has_account = true`: Hier hat sich jemand selbst registriert.
      const registered = byEmail.find((c) => c.has_account) ?? null
      // Bevorzugt über die Odoo-ID, sonst über die Adresse ohne Konto.
      const imported =
        (id
          ? byEmail.find(
              (c) =>
                odooPartnerIdOf(c.metadata as Record<string, unknown> | null) === id,
            )
          : undefined) ??
        byEmail.find((c) => !c.has_account) ??
        null

      const [providerIdentity] = await authService.listProviderIdentities(
        { entity_id: email, provider: "emailpass" },
        { select: ["auth_identity_id", "entity_id"], take: 1 },
      )

      let identityCustomerId: string | null = null
      let authIdentityId: string | null = null
      if (providerIdentity?.auth_identity_id) {
        authIdentityId = providerIdentity.auth_identity_id
        const authIdentity = await authService.retrieveAuthIdentity(authIdentityId)
        identityCustomerId =
          ((authIdentity?.app_metadata as Record<string, unknown> | null)?.customer_id as
            | string
            | undefined) ?? null
      }

      const decision = decideClaim({
        imported: imported
          ? { id: imported.id, hasAccount: !!imported.has_account }
          : null,
        registered: registered
          ? { id: registered.id, hasAccount: !!registered.has_account }
          : null,
        identity: authIdentityId ? { authIdentityId, customerId: identityCustomerId } : null,
      })

      counts[decision.action]++

      if (decision.action === "conflict") {
        // Keine Adresse im Log, die Odoo-ID genügt.
        logger.warn(
          `[odoo] Konflikt: zwei Kundendatensätze zur selben Adresse (odoo_partner_id=${
            id ?? "?"
          }). Manuell zusammenführen; dieser Datensatz wurde nicht angefasst.`,
        )
        continue
      }

      if (decision.action === "skip") continue

      if (dryRun) {
        anmeldefaehig.push(email)
        continue
      }

      if (decision.action === "link") {
        await setAuthAppMetadataWorkflow(container).run({
          input: {
            authIdentityId: decision.authIdentityId,
            actorType: "customer",
            value: decision.customerId,
          },
        })
        anmeldefaehig.push(email)
        continue
      }

      if (decision.action === "claim") {
        const { success, authIdentity, error } = await authService.register("emailpass", {
          body: { email, password: unguessablePassword() },
        } as never)
        if (!success || !authIdentity) {
          logger.warn(`[odoo] Identität nicht anlegbar (${error ?? "unbekannt"}).`)
          failed++
          continue
        }

        await setAuthAppMetadataWorkflow(container).run({
          input: {
            authIdentityId: authIdentity.id,
            actorType: "customer",
            value: decision.customerId,
          },
        })

        if (decision.setHasAccount) {
          // `has_account` steht nicht in `UpdateCustomerDTO`, daher der Umweg um die Typen. Das
          // Konto ist auch ohne das Flag anmeldefähig, ein Fehler darf den Umzug also nicht
          // anhalten.
          // Die Methode nicht in eine Variable ziehen: MedusaService braucht sein `this`.
          try {
            await (
              customerService as unknown as {
                updateCustomers(
                  id: string,
                  data: Record<string, unknown>,
                ): Promise<unknown>
              }
            ).updateCustomers(decision.customerId, { has_account: true })
          } catch (err) {
            logger.warn(
              `[odoo] has_account liess sich nicht setzen (${
                err instanceof Error ? err.message.slice(0, 200) : "unbekannt"
              }) — das Konto funktioniert trotzdem.`,
            )
          }
        }

        anmeldefaehig.push(email)
        continue
      }

      // decision.action === "create"
      const { success, authIdentity, error } = await authService.register("emailpass", {
        body: { email, password: unguessablePassword() },
      } as never)
      if (!success || !authIdentity) {
        logger.warn(`[odoo] Identität nicht anlegbar (${error ?? "unbekannt"}).`)
        failed++
        continue
      }
      await createCustomerAccountWorkflow(container).run({
        input: { authIdentityId: authIdentity.id, customerData: toCustomerData(row) },
      })
      anmeldefaehig.push(email)
    } catch (err) {
      // Keine Adresse im Log.
      failed++
      logger.error(
        `[odoo] Datensatz fehlgeschlagen: ${
          err instanceof Error ? err.message : "unbekannt"
        }`,
      )
    }
  }

  logger.info(
    `[odoo] ${counts.claim} übernommen, ${counts.link} verknüpft, ${counts.create} neu angelegt, ` +
      `${counts.skip} bereits anmeldefähig, ${counts.conflict} Konflikte, ` +
      `${ungueltig} ohne gültige Adresse, ${failed} fehlgeschlagen` +
      `${dryRun ? " (Probelauf, nichts geschrieben)" : ""}.`,
  )
  if (dryRun) {
    logger.info(applyHint(args))
  }

  if (counts.conflict > 0) {
    logger.warn(
      "[odoo] Konflikte gefunden: zu diesen Adressen gibt es zwei Kundendatensätze. " +
        "Bestellungen und Adressen hängen am importierten, das Konto am neu registrierten. " +
        "Vor dem Umzug im Admin zusammenführen.",
    )
  }

  if (invite && anmeldefaehig.length && !dryRun) {
    // Erst nach dem Durchlauf, damit ein Abbruch keine E-Mails für Konten erzeugt, die es nicht
    // gibt.
    const config = container.resolve(ContainerRegistrationKeys.CONFIG_MODULE)
    for (const email of anmeldefaehig) {
      await generateResetPasswordTokenWorkflow(container).run({
        input: {
          entityId: email,
          actorType: "customer",
          provider: "emailpass",
          secret: config.projectConfig.http.jwtSecret as string,
        },
        throwOnError: false,
      })
    }
    // Das Token gilt 15 Minuten. Wer später klickt, muss auf der Anmeldeseite einen neuen Link
    // anfordern; die Mail sagt das (lib/password-reset-email.ts).
    logger.info(
      `[odoo] ${anmeldefaehig.length} Einladungen zum Passwortsetzen angestossen.`,
    )
  }
}
