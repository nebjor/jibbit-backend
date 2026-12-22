import type { MedusaRequest } from "@medusajs/framework/http"
import { LEGACY_CLIENT_IP_HEADER, getShopConfig } from "./shop-config"

const IP_LIKE = /^[0-9a-fA-F:.]{3,45}$/

function header(req: MedusaRequest, name: string): string | undefined {
  const value = req.headers?.[name]
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined
}

/**
 * Schlüssel für Zähler, nie fürs Log.
 * Die Storefront ruft vom Server aus auf und reicht die Adresse des Besuchers im Header mit. Der
 * Aufruf braucht den geheimen Publishable Key, der Header ist also nicht frei von aussen setzbar.
 * Ohne ihn gilt der letzte Eintrag von `x-forwarded-for` (vom nächsten Proxy angehängt), sonst die
 * Socket-Adresse. Bei `undefined` lehnt der Zähler ab.
 */
export function clientKey(req: MedusaRequest): string | undefined {
  const hint = header(req, getShopConfig().clientIpHeader) ?? header(req, LEGACY_CLIENT_IP_HEADER)
  if (hint && IP_LIKE.test(hint)) return hint

  const forwarded = header(req, "x-forwarded-for")
  const last = forwarded?.split(",").pop()?.trim()
  if (last && IP_LIKE.test(last)) return last

  const ip = (req as { ip?: string }).ip
  return ip && IP_LIKE.test(ip) ? ip : undefined
}
