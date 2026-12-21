import type { Logger, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

/**
 * Versand von E-Mails, der NIE wirft.
 *
 * Eine Benachrichtigung ist Beiwerk: eine Bestellung oder ein Reset-Request
 * darf nicht scheitern, weil der Mailserver klemmt. Fehler landen im Log —
 * ohne E-Mail-Adressen (Personendaten) und ohne Inhalt (Reset-Token).
 */

export interface EmailContent {
  subject: string
  text: string
  html: string
}

export interface EmailMessage {
  to: string
  template: string
  content: EmailContent
  trigger: string
  resourceId?: string
  /** Wird in der Datenbank gespeichert — nur Unkritisches, niemals Tokens. */
  data?: Record<string, unknown>
  /**
   * Schutz vor Doppelversand: Gibt es zu diesem Schlüssel schon eine
   * erfolgreich versendete Notification, verschickt das Notification-Modul
   * keine zweite. Fehlgeschlagene Versuche sperren nicht.
   */
  idempotencyKey?: string
}

export function describeError(err: unknown): string {
  if (!(err instanceof Error)) return "unbekannter Fehler"
  const message = err.message.replace(/[^\s@<>"',;:]+@[^\s@<>"',;:]+/g, "<adresse>")
  return `${err.name}: ${message}`.replace(/\s+/g, " ").trim()
}

export async function sendEmail(
  container: MedusaContainer,
  { to, template, content, trigger, resourceId, data, idempotencyKey }: EmailMessage
): Promise<boolean> {
  const logger: Logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    await container.resolve(Modules.NOTIFICATION).createNotifications({
      to,
      channel: "email",
      template,
      trigger_type: trigger,
      resource_id: resourceId,
      data,
      content,
      ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    })
    return true
  } catch (err) {
    logger.error(`[notify] E-Mail "${template}" nicht versendet: ${describeError(err)}`)
    return false
  }
}
