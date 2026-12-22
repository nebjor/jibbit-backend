import { escapeHtml } from "./email-format"
import { getShopConfig } from "./shop-config"

/** Die Mails an den Betreiber selbst haben bewusst keinen Gruss. */
const GRUSS = "Liebe Grüsse"

export function grussText(): string[] {
  return [GRUSS, getShopConfig().mailSignature]
}

export function grussHtml(): string {
  return `<p>${GRUSS}<br>${escapeHtml(getShopConfig().mailSignature)}</p>`
}
