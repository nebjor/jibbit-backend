/**
 * Widget «Nachbestellen» (Produktseite, Seitenspalte): beim Grosshändler
 * nachbestellen, ohne sich dort einzuloggen.
 *
 *   1. Menge eingeben → «Beim Lieferanten prüfen»: das Backend füllt den
 *      Lieferanten-Warenkorb, liest den echten Betrag (inkl. Versand) und
 *      leert ihn wieder. Bestellt wird dabei nichts.
 *   2. Betrag ansehen, Häkchen setzen → «Verbindlich bestellen».
 *   3. Rückfrage bestätigen → Bestellung; die Bestellnummer erscheint hier
 *      und im Protokoll.
 *
 * Woher Lieferant und Artikelnummer kommen: product.metadata.suppliers (siehe
 * lib/nachschub.ts). Fehlt beides, lässt es sich hier erfassen.
 * Ablauf und Sicherungen: docs/nachbestellung.md.
 */
import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { DetailWidgetProps, HttpTypes } from "@medusajs/framework/types"
import { ArrowPath, ShoppingCart } from "@medusajs/icons"
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Container,
  Drawer,
  Heading,
  Input,
  Label,
  Select,
  Table,
  Text,
  toast,
  usePrompt,
} from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import {
  effektiveLieferantenMetadata,
  lieferantenEingabeAusMetadata,
  lieferantenFormularMetadata,
  parseLieferanten,
} from "../../lib/nachschub"
import {
  NACHBESTELL_LIEFERANTEN,
  Nachbestellbar,
  nachbestellbareEintraege,
} from "../../lib/nachbestellung/erkennung"
import { sdk } from "../lib/sdk"

type LieferantId = keyof typeof NACHBESTELL_LIEFERANTEN

type Einstellungen = {
  modus: "probelauf" | "live"
  max_betrag: number
  max_menge: number
  lieferanten: { id: LieferantId; name: string; waehrung: string; eingerichtet: boolean }[]
}

type Warenkorb = {
  waehrung: string
  positionen: {
    artikelnummer: string
    menge: number
    name: string
    stueckpreis: number | null
    zeilensumme: number | null
  }[]
  zwischensumme: number | null
  versand: number | null
  gesamt: number
  versandart: string | null
  zahlart: string | null
  hinweise: string[]
}

type Vorschau = {
  warenkorb: Warenkorb
  modus: "probelauf" | "live"
  beleg: string | null
  sperrgrund: string | null
}

type Ergebnis = {
  status: "bestellt" | "probelauf"
  bestellnummer: string | null
  gesamt: number
  waehrung: string
}

type ProtokollEintrag = {
  zeit: string
  status: "bestellt" | "probelauf" | "fehler" | "unklar"
  positionen: { artikelnummer: string; menge: number }[]
  gesamt: number
  waehrung: string
  bestellnummer?: string
  fehler?: string
}

type Fehler = Error & { unklar?: boolean }

const geld = (waehrung: string, n: number | null) =>
  n === null
    ? "–"
    : `${waehrung} ${n.toLocaleString("de-CH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const datum = (iso: string) =>
  new Date(iso).toLocaleString("de-CH", { dateStyle: "short", timeStyle: "short" })

const NachbestellenWidget = ({ data: product }: DetailWidgetProps<HttpTypes.AdminProduct>) => {
  const { data: einstellungen } = useQuery({
    queryKey: ["nachbestellung", "einstellungen"],
    queryFn: () => sdk.client.fetch<Einstellungen>("/admin/nachbestellung"),
  })

  const lieferanten = parseLieferanten(
    effektiveLieferantenMetadata(
      product.metadata ?? null,
      (product.variants ?? []).map((v) => v?.metadata ?? null)
    ).metadata
  )
  const eintraege = nachbestellbareEintraege(lieferanten)

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between gap-x-2 px-6 py-4">
        <Heading level="h2">Nachbestellen</Heading>
        {einstellungen?.modus === "probelauf" && (
          <Badge size="2xsmall" color="orange">
            Probelauf
          </Badge>
        )}
      </div>

      {eintraege.length ? (
        eintraege.map((e) => (
          <EintragZeile
            key={`${e.lieferant}:${e.artikelnummer}`}
            eintrag={e}
            product={product}
            einstellungen={einstellungen}
          />
        ))
      ) : (
        <LieferantErfassen product={product} />
      )}
    </Container>
  )
}

const EintragZeile = ({
  eintrag,
  product,
  einstellungen,
}: {
  eintrag: Nachbestellbar
  product: HttpTypes.AdminProduct
  einstellungen?: Einstellungen
}) => {
  const info = einstellungen?.lieferanten.find((l) => l.id === eintrag.lieferant)
  const { data: protokoll } = useQuery({
    queryKey: ["nachbestellung", "protokoll", eintrag.artikelnummer],
    queryFn: () =>
      sdk.client.fetch<{ eintraege: ProtokollEintrag[] }>("/admin/nachbestellung/protokoll", {
        query: { artikelnummer: eintrag.artikelnummer, limit: 3 },
      }),
  })
  const letzte = protokoll?.eintraege.find((e) => e.status === "bestellt")
  const offen = protokoll?.eintraege.find((e) => e.status === "unklar")

  return (
    <div className="flex flex-col gap-y-2 px-6 py-4">
      <div className="flex items-center justify-between gap-x-2">
        <div>
          <Text size="small" leading="compact" weight="plus">
            {NACHBESTELL_LIEFERANTEN[eintrag.lieferant].name}
          </Text>
          <Text size="small" leading="compact" className="text-ui-fg-subtle">
            Art.-Nr. {eintrag.artikelnummer}
          </Text>
        </div>
        {info?.eingerichtet && einstellungen && (
          <NachbestellDialog eintrag={eintrag} product={product} einstellungen={einstellungen} />
        )}
      </div>
      {info && !info.eingerichtet && (
        <Text size="small" className="text-ui-fg-subtle">
          Keine Zugangsdaten für {info.name} auf dem Server eingerichtet (siehe
          docs/nachbestellung.md).
        </Text>
      )}
      {letzte && (
        <Text size="small" className="text-ui-fg-subtle">
          Zuletzt bestellt: {letzte.positionen[0]?.menge} Stk. am {datum(letzte.zeit)}
          {letzte.bestellnummer ? ` · Nr. ${letzte.bestellnummer}` : ""}
        </Text>
      )}
      {offen && (
        <Text size="small" className="text-ui-fg-error">
          Unklarer Ausgang am {datum(offen.zeit)} — im Konto beim Lieferanten prüfen, ob diese
          Bestellung angekommen ist.
        </Text>
      )}
    </div>
  )
}

type Schritt = "menge" | "pruefen" | "fertig"

const NachbestellDialog = ({
  eintrag,
  product,
  einstellungen,
}: {
  eintrag: Nachbestellbar
  product: HttpTypes.AdminProduct
  einstellungen: Einstellungen
}) => {
  const queryClient = useQueryClient()
  const prompt = usePrompt()
  const [offen, setOffen] = useState(false)
  const [schritt, setSchritt] = useState<Schritt>("menge")
  const [menge, setMenge] = useState("")
  const [vorschau, setVorschau] = useState<Vorschau | null>(null)
  const [bestaetigt, setBestaetigt] = useState(false)
  const [ergebnis, setErgebnis] = useState<Ergebnis | null>(null)
  const [unklar, setUnklar] = useState<string | null>(null)

  const lieferantName = NACHBESTELL_LIEFERANTEN[eintrag.lieferant].name
  const mengeZahl = Number(menge)
  const mengeOk =
    Number.isInteger(mengeZahl) && mengeZahl >= 1 && mengeZahl <= einstellungen.max_menge

  const oeffnen = (o: boolean) => {
    if (o) {
      setSchritt("menge")
      setMenge("")
      setVorschau(null)
      setBestaetigt(false)
      setErgebnis(null)
      setUnklar(null)
    }
    setOffen(o)
  }

  const pruefen = useMutation({
    mutationFn: () =>
      sdk.client.fetch<Vorschau>("/admin/nachbestellung/vorschau", {
        method: "POST",
        body: {
          lieferant: eintrag.lieferant,
          positionen: [{ artikelnummer: eintrag.artikelnummer, menge: mengeZahl }],
          product_id: product.id,
        },
      }),
    onSuccess: (v) => {
      setVorschau(v)
      setBestaetigt(false)
      setSchritt("pruefen")
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const bestellen = useMutation({
    mutationFn: (beleg: string) =>
      sdk.client.fetch<Ergebnis>("/admin/nachbestellung/bestellen", {
        method: "POST",
        body: { beleg, bestaetigt: true },
      }),
    onSuccess: (r) => {
      setErgebnis(r)
      setSchritt("fertig")
      queryClient.invalidateQueries({ queryKey: ["nachbestellung", "protokoll"] })
    },
    onError: (e: Fehler) => {
      queryClient.invalidateQueries({ queryKey: ["nachbestellung", "protokoll"] })
      if (e.unklar || /prüfen, ob die Bestellung angekommen/.test(e.message)) {
        // Kein «nochmals versuchen» — das könnte doppelt bestellen.
        setUnklar(e.message)
        setSchritt("fertig")
      } else {
        toast.error(e.message)
        // Beleg ist verbraucht: neu prüfen.
        setSchritt("menge")
      }
    },
  })

  const absenden = async () => {
    if (!vorschau?.beleg) {
      return
    }
    const k = vorschau.warenkorb
    const ok = await prompt({
      title: vorschau.modus === "live" ? "Wirklich bestellen?" : "Probelauf starten?",
      description:
        vorschau.modus === "live"
          ? `${mengeZahl} × ${k.positionen[0]?.name ?? eintrag.artikelnummer} bei ${lieferantName} ` +
            `für ${geld(k.waehrung, k.gesamt)}. Die Bestellung ist verbindlich und lässt sich hier ` +
            `nicht rückgängig machen.`
          : `Läuft bis unmittelbar vor das Absenden — bei ${lieferantName} wird nichts bestellt.`,
      confirmText: vorschau.modus === "live" ? "Jetzt verbindlich bestellen" : "Probelauf starten",
      cancelText: "Abbrechen",
    })
    if (ok) {
      bestellen.mutate(vorschau.beleg)
    }
  }

  const k = vorschau?.warenkorb

  return (
    <Drawer open={offen} onOpenChange={oeffnen}>
      <Drawer.Trigger asChild>
        <Button size="small" variant="secondary">
          <ShoppingCart /> Nachbestellen
        </Button>
      </Drawer.Trigger>
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title>Nachbestellen bei {lieferantName}</Drawer.Title>
        </Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-4 overflow-y-auto">
          {einstellungen.modus === "probelauf" && (
            <Alert variant="warning">
              Probelauf-Modus: es wird nichts bestellt. Echte Bestellungen erst mit
              NACHBESTELLUNG_MODUS=live auf dem Server.
            </Alert>
          )}

          <div>
            <Text size="small" weight="plus">
              {product.title}
            </Text>
            <Text size="small" className="text-ui-fg-subtle">
              Art.-Nr. {eintrag.artikelnummer} bei {lieferantName}
            </Text>
          </div>

          {schritt === "menge" && (
            <div className="flex flex-col gap-y-1">
              <Label size="small" weight="plus">
                Menge (Bestelleinheit des Lieferanten)
              </Label>
              <Input
                size="small"
                type="number"
                min={1}
                max={einstellungen.max_menge}
                step={1}
                autoFocus
                value={menge}
                onChange={(e) => setMenge(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && mengeOk && !pruefen.isPending) {
                    pruefen.mutate()
                  }
                }}
              />
              <Text size="small" className="text-ui-fg-subtle">
                Gezählt wird wie im Shop des Lieferanten (z.B. Boxen/Displays, nicht Einzelstücke).
              </Text>
              {pruefen.isPending && (
                <Text size="small" className="text-ui-fg-subtle">
                  Warenkorb bei {lieferantName} wird geprüft … (dauert einige Sekunden)
                </Text>
              )}
            </div>
          )}

          {schritt === "pruefen" && k && (
            <div className="flex flex-col gap-y-3">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>Artikel</Table.HeaderCell>
                    <Table.HeaderCell>Menge</Table.HeaderCell>
                    <Table.HeaderCell>Summe</Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {k.positionen.map((p) => (
                    <Table.Row key={p.artikelnummer}>
                      <Table.Cell>
                        <div className="whitespace-normal">{p.name}</div>
                        <div className="text-ui-fg-subtle">
                          {p.artikelnummer}
                          {p.stueckpreis !== null ? ` · ${geld(k.waehrung, p.stueckpreis)}/Stk.` : ""}
                        </div>
                      </Table.Cell>
                      <Table.Cell>{p.menge}</Table.Cell>
                      <Table.Cell>{geld(k.waehrung, p.zeilensumme)}</Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
              <div className="flex flex-col gap-y-1">
                <Zeile titel="Zwischensumme" wert={geld(k.waehrung, k.zwischensumme)} />
                <Zeile titel="Versand" wert={geld(k.waehrung, k.versand)} />
                <Zeile titel="Gesamt (laut Lieferant)" wert={geld(k.waehrung, k.gesamt)} fett />
                {k.versandart && <Zeile titel="Versandart" wert={k.versandart} />}
                {k.zahlart && <Zeile titel="Zahlart" wert={k.zahlart} />}
              </div>
              {k.hinweise.map((h) => (
                <Alert key={h} variant="info">
                  {h}
                </Alert>
              ))}
              {vorschau.sperrgrund ? (
                <Alert variant="error">{vorschau.sperrgrund}</Alert>
              ) : (
                <div className="flex items-start gap-x-2">
                  <Checkbox
                    id="nachbestellung-bestaetigt"
                    checked={bestaetigt}
                    onCheckedChange={(c) => setBestaetigt(c === true)}
                  />
                  <Label htmlFor="nachbestellung-bestaetigt" size="small">
                    Ich bestelle {mengeZahl} × {k.positionen[0]?.name} bei {lieferantName} für{" "}
                    {geld(k.waehrung, k.gesamt)} verbindlich und akzeptiere dabei die AGB von{" "}
                    {lieferantName}.
                  </Label>
                </div>
              )}
              <Text size="small" className="text-ui-fg-subtle">
                Die Bestätigung gilt 15 Minuten. Ändert sich der Betrag beim Lieferanten bis dahin,
                wird nichts bestellt.
              </Text>
            </div>
          )}

          {schritt === "fertig" && ergebnis && (
            <Alert variant="success">
              {ergebnis.status === "bestellt"
                ? `Bestellt bei ${lieferantName} — Bestellnummer ${ergebnis.bestellnummer}, ` +
                  `${geld(ergebnis.waehrung, ergebnis.gesamt)}.`
                : `Probelauf erfolgreich: bis vor das Absenden alles in Ordnung ` +
                  `(${geld(ergebnis.waehrung, ergebnis.gesamt)}). Nichts bestellt, Warenkorb wieder geleert.`}
            </Alert>
          )}
          {schritt === "fertig" && unklar && (
            <Alert variant="error">
              {unklar} Nicht erneut bestellen, bevor das geklärt ist.
            </Alert>
          )}
        </Drawer.Body>
        <Drawer.Footer>
          {schritt === "menge" && (
            <>
              <Drawer.Close asChild>
                <Button size="small" variant="secondary">
                  Abbrechen
                </Button>
              </Drawer.Close>
              <Button
                size="small"
                disabled={!mengeOk}
                isLoading={pruefen.isPending}
                onClick={() => pruefen.mutate()}
              >
                Beim Lieferanten prüfen
              </Button>
            </>
          )}
          {schritt === "pruefen" && (
            <>
              <Button
                size="small"
                variant="secondary"
                disabled={bestellen.isPending}
                onClick={() => setSchritt("menge")}
              >
                <ArrowPath /> Menge ändern
              </Button>
              <Button
                size="small"
                variant={vorschau?.modus === "live" ? "danger" : "primary"}
                disabled={!bestaetigt || !vorschau?.beleg}
                isLoading={bestellen.isPending}
                onClick={absenden}
              >
                {vorschau?.modus === "live" ? "Verbindlich bestellen" : "Probelauf ausführen"}
              </Button>
            </>
          )}
          {schritt === "fertig" && (
            <Drawer.Close asChild>
              <Button size="small">Schliessen</Button>
            </Drawer.Close>
          )}
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer>
  )
}

const Zeile = ({ titel, wert, fett }: { titel: string; wert: string; fett?: boolean }) => (
  <div className="flex justify-between gap-x-4">
    <Text size="small" className="text-ui-fg-subtle">
      {titel}
    </Text>
    <Text size="small" weight={fett ? "plus" : "regular"}>
      {wert}
    </Text>
  </div>
)

/**
 * Lieferant + Artikelnummer erfassen, wenn das Produkt noch keinen
 * nachbestellbaren Eintrag hat. Geschrieben wird GEMERGT in
 * product.metadata.suppliers (lieferantenFormularMetadata) — bestehende
 * Lieferanten und fremde Schlüssel bleiben erhalten.
 */
const LieferantErfassen = ({ product }: { product: HttpTypes.AdminProduct }) => {
  const queryClient = useQueryClient()
  const [lieferant, setLieferant] = useState<LieferantId | "">("")
  const [artikelnummer, setArtikelnummer] = useState("")

  const speichern = useMutation({
    mutationFn: () => {
      const effektiv = effektiveLieferantenMetadata(
        product.metadata ?? null,
        (product.variants ?? []).map((v) => v?.metadata ?? null)
      ).metadata
      const info = NACHBESTELL_LIEFERANTEN[lieferant as LieferantId]
      const liste = [
        ...lieferantenEingabeAusMetadata(effektiv),
        {
          name: info.name,
          url: `https://${info.host}`,
          article_number: artikelnummer.trim(),
          country: info.land,
        },
      ]
      return sdk.admin.product.update(product.id, {
        metadata: lieferantenFormularMetadata(product.metadata ?? null, liste),
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products"] })
      queryClient.invalidateQueries({ queryKey: ["product"] })
      toast.success("Lieferant gespeichert")
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="flex flex-col gap-y-3 px-6 py-4">
      <Text size="small" className="text-ui-fg-subtle">
        Für dieses Produkt ist noch kein Lieferant mit Artikelnummer erfasst.
      </Text>
      <div className="flex flex-col gap-y-1">
        <Label size="small" weight="plus">
          Lieferant
        </Label>
        <Select value={lieferant} onValueChange={(v) => setLieferant(v as LieferantId)}>
          <Select.Trigger>
            <Select.Value placeholder="Wählen …" />
          </Select.Trigger>
          <Select.Content>
            {(Object.keys(NACHBESTELL_LIEFERANTEN) as LieferantId[]).map((id) => (
              <Select.Item key={id} value={id}>
                {NACHBESTELL_LIEFERANTEN[id].name}
              </Select.Item>
            ))}
          </Select.Content>
        </Select>
      </div>
      <div className="flex flex-col gap-y-1">
        <Label size="small" weight="plus">
          Artikelnummer beim Lieferanten
        </Label>
        <Input
          size="small"
          placeholder="z.B. RB7321 oder PURIZE-098"
          value={artikelnummer}
          onChange={(e) => setArtikelnummer(e.target.value)}
        />
      </div>
      <div>
        <Button
          size="small"
          variant="secondary"
          disabled={!lieferant || !artikelnummer.trim()}
          isLoading={speichern.isPending}
          onClick={() => speichern.mutate()}
        >
          Speichern
        </Button>
      </div>
    </div>
  )
}

export const config = defineWidgetConfig({
  zone: "product.details.side.after",
})

export default NachbestellenWidget
