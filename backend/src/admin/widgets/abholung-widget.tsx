/**
 * Bietet bei Abholbestellungen «Wurde abgeholt» an, blendet «Als versendet markieren» aus und zeigt
 * «Wartet auf Abholung» statt «Wartet auf Versand». Ablauf: docs/abholung-im-laden.md
 * Der Knopf hat weder `data-`-Attribut noch eigene Klasse, darum wird er über Medusas übersetzte
 * Beschriftung gefunden. Bricht das bei einem Update, ist er wieder sichtbar, aber wirkungslos: Der
 * Server antwortet 403 (src/lib/abholung-schutz.ts).
 */
import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { DetailWidgetProps, HttpTypes } from "@medusajs/framework/types"
import { Badge, Button, Container, Heading, Text, toast, usePrompt } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import { useTranslation } from "react-i18next"

import { abholZustand, aktiveLieferungen } from "../../lib/abholung"
import { sdk } from "../lib/sdk"

type AbholAntwort = { order_id: string; abholung: boolean; offen: string[] }

const SCHLUESSEL_VERSENDET = "orders.fulfillment.markAsShipped"
const MARKE = "data-abholung-versteckt"
const SCHLUESSEL_WARTET_VERSAND = "orders.fulfillment.status.awaitingShipping"
const SCHLUESSEL_WARTET_ABHOLUNG = "orders.fulfillment.status.awaitingPickup"

const datum = (wert: string | Date | null | undefined) =>
  wert
    ? new Date(wert).toLocaleString("de-CH", { dateStyle: "medium", timeStyle: "short" })
    : ""

const useVersendetAusblenden = (aktiv: boolean) => {
  const { t, i18n } = useTranslation()

  useEffect(() => {
    if (!aktiv) return
    const beschriftung = t(SCHLUESSEL_VERSENDET)
    if (!beschriftung || beschriftung === SCHLUESSEL_VERSENDET) return

    const verstecken = () => {
      document.querySelectorAll("button").forEach((knopf) => {
        if (knopf.style.display === "none") return
        if ((knopf.textContent?.trim() ?? "") !== beschriftung) return
        knopf.style.display = "none"
        knopf.setAttribute(MARKE, "")
        // Leere Fusszeile der Karte (grauer Balken) mit ausblenden, auch wenn zugestellt-ausblenden
        // den anderen Knopf darin versteckt hat.
        const leiste = knopf.parentElement
        if (
          leiste &&
          leiste.style.display !== "none" &&
          Array.from(leiste.children).every((k) => (k as HTMLElement).style.display === "none")
        ) {
          leiste.style.display = "none"
          leiste.setAttribute(MARKE, "")
        }
      })
    }

    verstecken()
    const beobachter = new MutationObserver(verstecken)
    beobachter.observe(document.body, { childList: true, subtree: true })
    return () => {
      beobachter.disconnect()
      // Bei einer Versandbestellung darf nichts versteckt bleiben, falls das Dashboard Elemente
      // wiederverwendet.
      document.querySelectorAll<HTMLElement>(`[${MARKE}]`).forEach((el) => {
        el.style.display = ""
        el.removeAttribute(MARKE)
      })
    }
  }, [aktiv, t, i18n.language])
}

/**
 * Ändert nur den Inhalt des Textknotens, nie den Knoten selbst: So kann React ihn weiter
 * aktualisieren.
 */
const useStatusAbholung = (aktiv: boolean) => {
  const { t, i18n } = useTranslation()

  useEffect(() => {
    if (!aktiv) return
    const versand = t(SCHLUESSEL_WARTET_VERSAND)
    const abholung = t(SCHLUESSEL_WARTET_ABHOLUNG)
    if (!versand || versand === SCHLUESSEL_WARTET_VERSAND) return
    if (!abholung || abholung === SCHLUESSEL_WARTET_ABHOLUNG) return

    const geaendert = new Set<ChildNode>()
    const umschreiben = () => {
      document.querySelectorAll("span").forEach((span) => {
        span.childNodes.forEach((knoten) => {
          if (knoten.nodeType !== Node.TEXT_NODE || knoten.nodeValue !== versand) return
          knoten.nodeValue = abholung
          geaendert.add(knoten)
        })
      })
    }

    umschreiben()
    const beobachter = new MutationObserver(umschreiben)
    // characterData: React ändert den Status im bestehenden Textknoten.
    beobachter.observe(document.body, { childList: true, subtree: true, characterData: true })
    return () => {
      beobachter.disconnect()
      // Für eine Versandbestellung danach wieder den echten Text zeigen.
      geaendert.forEach((knoten) => {
        if (knoten.nodeValue === abholung) knoten.nodeValue = versand
      })
    }
  }, [aktiv, t, i18n.language])
}

const AbholungWidget = ({ data: order }: DetailWidgetProps<HttpTypes.AdminOrder>) => {
  const abfrage = useQuery({
    queryKey: ["orders", "abholung", order.id],
    queryFn: () => sdk.client.fetch<AbholAntwort>(`/admin/orders/${order.id}/abholung`),
    retry: false,
  })
  const abholung = abfrage.data?.abholung === true

  useVersendetAusblenden(abholung)
  useStatusAbholung(abholung)

  // Schlägt die Abfrage fehl, bleibt das Dashboard, wie es ist; der Server sperrt trotzdem.
  if (!abholung) return null

  const alle = order.fulfillments ?? []
  const aktive = aktiveLieferungen(alle)

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h2">Abholung</Heading>
        <Badge size="2xsmall" color="blue">
          Abholung im Laden
        </Badge>
      </div>
      {aktive.length === 0 ? (
        <div className="px-6 py-4">
          <Text size="small" leading="compact" className="text-ui-fg-subtle">
            Zuerst Fulfillment anlegen – das schickt die Abholbereit-Mail.
          </Text>
        </div>
      ) : (
        aktive.map((lieferung) => (
          <AbholZeile
            key={lieferung.id}
            order={order}
            lieferung={lieferung}
            nummer={alle.findIndex((f) => f.id === lieferung.id) + 1}
          />
        ))
      )}
    </Container>
  )
}

const AbholZeile = ({
  order,
  lieferung,
  nummer,
}: {
  order: HttpTypes.AdminOrder
  lieferung: HttpTypes.AdminOrderFulfillment
  nummer: number
}) => {
  const queryClient = useQueryClient()
  const prompt = usePrompt()

  const abgeholt = useMutation({
    mutationFn: () =>
      sdk.client.fetch(`/admin/orders/${order.id}/abholung/${lieferung.id}/abgeholt`, {
        method: "POST",
      }),
    onSuccess: () => {
      // Lädt auch die Bestellung der Detailseite neu.
      queryClient.invalidateQueries({ queryKey: ["orders"] })
      toast.success(`Erfüllung #${nummer} als abgeholt markiert`)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const bestaetigen = async () => {
    const ok = await prompt({
      title: "Wurde abgeholt?",
      description:
        `Erfüllung #${nummer} von Bestellung #${order.display_id} als abgeholt markieren. ` +
        "Das lässt sich in der Oberfläche nicht rückgängig machen. Die Kundin bekommt keine Mail.",
      confirmText: "Wurde abgeholt",
      cancelText: "Abbrechen",
      variant: "confirmation",
    })
    if (ok) abgeholt.mutate()
  }

  const zustand = abholZustand(lieferung)

  return (
    <div className="flex items-center justify-between gap-x-4 px-6 py-4">
      <div>
        <Text size="small" leading="compact" weight="plus">
          Erfüllung #{nummer}
        </Text>
        <Text size="small" leading="compact" className="text-ui-fg-subtle">
          {zustand === "abgeholt"
            ? `Abgeholt am ${datum(lieferung.delivered_at)}`
            : `Abholbereit seit ${datum(lieferung.created_at)}`}
        </Text>
      </div>
      {zustand === "offen" && (
        <Button size="small" variant="secondary" onClick={bestaetigen} isLoading={abgeholt.isPending}>
          Wurde abgeholt
        </Button>
      )}
    </div>
  )
}

export const config = defineWidgetConfig({
  zone: "order.details.side.before",
})

export default AbholungWidget
