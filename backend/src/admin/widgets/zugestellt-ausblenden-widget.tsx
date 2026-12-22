/**
 * Versteckt «Als geliefert markieren» (bei Abholung «Als abgeholt markieren»): Der Shop weiss
 * nicht, wann die Post zustellt.
 * Der Knopf hat weder `data-`-Attribut noch eigene Klasse, darum wird er über Medusas übersetzte
 * Beschriftung gefunden. Bricht das bei einem Update, ist er wieder sichtbar, aber wirkungslos: Der
 * Server antwortet 403 (src/lib/zugestellt-schutz.ts).
 */
import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { useEffect } from "react"
import { useTranslation } from "react-i18next"

const SCHLUESSEL = [
  "orders.fulfillment.markAsDelivered",
  "orders.fulfillment.markAsPickedUp",
]

const ZugestelltAusblendenWidget = () => {
  const { t, i18n } = useTranslation()

  useEffect(() => {
    const beschriftungen = new Set(
      SCHLUESSEL.map((k) => t(k)).filter((s) => s && !SCHLUESSEL.includes(s))
    )
    if (!beschriftungen.size) return

    const verstecken = () => {
      document.querySelectorAll("button").forEach((knopf) => {
        if (beschriftungen.has(knopf.textContent?.trim() ?? "")) {
          knopf.style.display = "none"
          // Leere Fusszeile der Karte (grauer Balken) mit ausblenden.
          const leiste = knopf.parentElement
          if (
            leiste &&
            Array.from(leiste.children).every(
              (k) => (k as HTMLElement).style.display === "none"
            )
          ) {
            leiste.style.display = "none"
          }
        }
      })
    }

    verstecken()
    const beobachter = new MutationObserver(verstecken)
    beobachter.observe(document.body, { childList: true, subtree: true })
    return () => beobachter.disconnect()
  }, [t, i18n.language])

  return null
}

export const config = defineWidgetConfig({
  zone: "order.details.side.after",
})

export default ZugestelltAusblendenWidget
