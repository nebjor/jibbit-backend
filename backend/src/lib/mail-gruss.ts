import { escapeHtml } from "./email-format"
import { getShopConfig } from "./shop-config"

/**
 * Grussformel am Ende jeder Mail an Kundschaft und Team: «Liebe Grüsse, Joris».
 * Der Name kommt aus `SHOP_MAIL_SIGNATURE` (./shop-config.ts). Die Mails an den
 * Betreiber selbst (neue Bestellung, Produktwunsch, Nachbestell-Anfrage) haben
 * bewusst keine.
 */
const GRUSS = "Liebe Grüsse"

/** Die Zeilen für den Textteil. */
export function grussText(): string[] {
  return [GRUSS, getShopConfig().mailSignature]
}

/** Der Absatz für den HTML-Teil. */
export function grussHtml(): string {
  return `<p>${GRUSS}<br>${escapeHtml(getShopConfig().mailSignature)}</p>`
}
