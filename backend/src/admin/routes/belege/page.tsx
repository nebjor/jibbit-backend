/**
 * Admin-Seite «Belege» — Beleg-Inbox (docs/belege.md).
 *
 * PDFs und Fotos hineinziehen → der Server liest lokal QR-Rechnung,
 * E-Rechnung (XML im PDF) und PDF-Text → Entwurf. In der Vorschau prüfst
 * und korrigierst du die Felder; die Prüfungen laufen live mit
 * (pruefungen.ts, dieselbe Logik wie im Server). Bestätigen erst ohne
 * Fehler und mit bewusst akzeptierten Warnungen. Bestätigte Belege sind fest.
 */
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Receipt, Trash } from "@medusajs/icons"
import {
  Badge,
  Button,
  Checkbox,
  Container,
  FocusModal,
  Heading,
  Input,
  Label,
  Select,
  Table,
  Tabs,
  Text,
  Textarea,
  toast,
  usePrompt,
} from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"

import { heuteZuerich, kannBestaetigen, pruefeBeleg } from "../../../lib/belege/pruefungen"
import { betragAusText } from "../../../lib/belege/text-heuristik"
import {
  BELEG_ART_NAMEN,
  BELEG_ARTEN,
  QUELLEN_NAMEN,
  WAEHRUNGEN,
  type Beleg,
  type BelegArt,
  type BelegDaten,
  type BelegMeta,
  type Pruefung,
  type Waehrung,
} from "../../../lib/belege/typen"
import { sdk } from "../../lib/sdk"

type Antwort = { beleg: Beleg; pruefungen: Pruefung[]; duplikate: Pruefung[] }

const geld = (n: number | null, w: string) =>
  n === null ? "–" : `${w} ${n.toLocaleString("de-CH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const datumText = (d: string | null) =>
  d ? new Date(`${d}T00:00:00`).toLocaleDateString("de-CH", { dateStyle: "medium" }) : "–"

function fehlerText(e: unknown): string {
  return (e as { message?: string })?.message ?? "Unbekannter Fehler."
}

/** Datei → Base64 ohne «data:…;base64,»-Präfix. */
function base64(datei: File): Promise<string> {
  return new Promise((ok, nein) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ""))
    r.onerror = () => nein(r.error)
    r.readAsDataURL(datei)
  })
}

/**
 * Originaldatei als blob:-Adresse. Ein iframe direkt auf die API-Route ginge
 * nicht: Caddy setzt auf der API-Domain «X-Frame-Options: DENY» (Caddyfile).
 * Eine blob:-Adresse hat keine HTTP-Header und wird deshalb angezeigt.
 */
function useDateiUrl(id: string): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let aktiv = true
    let erstellt: string | null = null
    sdk.client
      .fetch<Response>(`/admin/belege/${id}/datei`, { headers: { accept: "application/pdf,image/*" } })
      .then((r) => r.blob())
      .then((b) => {
        if (!aktiv) return
        erstellt = URL.createObjectURL(b)
        setUrl(erstellt)
      })
      .catch((e) => toast.error(`Datei konnte nicht geladen werden: ${fehlerText(e)}`))
    return () => {
      aktiv = false
      if (erstellt) URL.revokeObjectURL(erstellt)
    }
  }, [id])
  return url
}

// ------------------------------------------------------------------ Eingaben

const eingabe =
  "bg-ui-bg-field text-ui-fg-base border-ui-border-base shadow-borders-base h-8 w-full rounded-md border px-2 text-sm"

/** Zahlfeld, das «1'234.50» und «1234,50» versteht. Leer = null. */
function ZahlFeld(props: {
  wert: number | null
  aendern: (n: number | null) => void
  gesperrt?: boolean
  fehler?: boolean
  klein?: boolean
}) {
  const [text, setText] = useState(props.wert === null ? "" : String(props.wert))
  useEffect(() => {
    const geparst = text.trim() === "" ? null : betragAusText(text)
    if (geparst !== props.wert) setText(props.wert === null ? "" : String(props.wert))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.wert])
  return (
    <input
      className={`${eingabe} text-right ${props.fehler ? "border-ui-border-error" : ""} ${props.klein ? "w-24" : ""}`}
      inputMode="decimal"
      disabled={props.gesperrt}
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        const t = e.target.value.trim()
        if (t === "") props.aendern(null)
        else {
          const n = betragAusText(t) ?? (Number.isFinite(Number(t)) ? Number(t) : null)
          if (n !== null) props.aendern(n)
        }
      }}
    />
  )
}

function Feld(props: { label: string; quelle?: string; fehler?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-y-1">
      <div className="flex items-center gap-x-2">
        <Label size="xsmall" className={props.fehler ? "text-ui-fg-error" : ""}>
          {props.label}
        </Label>
        {props.quelle && (
          <Badge size="2xsmall" color="blue">
            {props.quelle}
          </Badge>
        )}
      </div>
      {props.children}
    </div>
  )
}

// ------------------------------------------------------------------ Prüfliste

function Pruefliste(props: { pruefungen: Pruefung[] }) {
  if (!props.pruefungen.length)
    return (
      <Text size="small" className="text-ui-fg-interactive">
        ✓ Alle Prüfungen bestanden.
      </Text>
    )
  const farbe = { fehler: "text-ui-fg-error", warnung: "text-ui-tag-orange-text", info: "text-ui-fg-subtle" }
  const zeichen = { fehler: "✕", warnung: "!", info: "i" }
  return (
    <ul className="flex flex-col gap-y-1">
      {props.pruefungen.map((p, i) => (
        <li key={i} className={`txt-small flex gap-x-2 ${farbe[p.stufe]}`}>
          <span className="w-3 shrink-0 font-semibold">{zeichen[p.stufe]}</span>
          <span>{p.text}</span>
        </li>
      ))}
    </ul>
  )
}

// -------------------------------------------------------------------- Editor

function BelegEditor(props: { id: string; schliessen: () => void }) {
  const qc = useQueryClient()
  const prompt = usePrompt()
  const { data, isLoading, error } = useQuery({
    queryKey: ["beleg", props.id],
    queryFn: () => sdk.client.fetch<Antwort>(`/admin/belege/${props.id}`),
  })
  const [d, setD] = useState<BelegDaten | null>(null)
  const [duplikate, setDuplikate] = useState<Pruefung[]>([])
  const [warnungenGelesen, setWarnungenGelesen] = useState(false)
  const dateiUrl = useDateiUrl(props.id)

  useEffect(() => {
    if (data) {
      setD(data.beleg.daten)
      setDuplikate(data.duplikate)
    }
  }, [data])

  const beleg = data?.beleg
  const fest = beleg?.status === "bestaetigt"
  const live = useMemo(
    () => (d && beleg ? [...duplikate, ...pruefeBeleg(d, { heute: heuteZuerich(), qr: beleg.erkennung.qr })] : []),
    [d, beleg, duplikate]
  )
  const warnungen = live.filter((p) => p.stufe === "warnung").map((p) => p.text)
  const markiert = new Set(live.filter((p) => p.stufe === "fehler").map((p) => p.feld))
  useEffect(() => setWarnungenGelesen(false), [warnungen.join("|")])

  const fertig = () => {
    qc.invalidateQueries({ queryKey: ["belege"] })
    qc.invalidateQueries({ queryKey: ["beleg", props.id] })
  }
  const speichern = useMutation({
    mutationFn: () =>
      sdk.client.fetch<Antwort>(`/admin/belege/${props.id}`, { method: "POST", body: { daten: d } }),
    onSuccess: (a) => {
      setDuplikate(a.duplikate)
      fertig()
      toast.success("Entwurf gespeichert")
    },
    onError: (e) => toast.error(fehlerText(e)),
  })
  const bestaetigen = useMutation({
    mutationFn: () =>
      sdk.client.fetch<Antwort>(`/admin/belege/${props.id}/bestaetigen`, {
        method: "POST",
        body: { daten: d, akzeptierte_warnungen: warnungenGelesen ? warnungen : [] },
      }),
    onSuccess: () => {
      fertig()
      toast.success("Beleg bestätigt")
      props.schliessen()
    },
    onError: (e) => toast.error(fehlerText(e)),
  })
  const verwerfen = useMutation({
    mutationFn: () => sdk.client.fetch(`/admin/belege/${props.id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["belege"] })
      toast.success("Entwurf verworfen")
      props.schliessen()
    },
    onError: (e) => toast.error(fehlerText(e)),
  })

  if (isLoading || !d || !beleg)
    return <Text className="p-6">{error ? fehlerText(error) : "Lade Beleg …"}</Text>

  const setze = <K extends keyof BelegDaten>(k: K, v: BelegDaten[K]) => setD({ ...d, [k]: v })
  const quelle = (k: keyof BelegDaten) => {
    const q = beleg.erkennung.quellen[k]
    return q && JSON.stringify(beleg.erkennung.daten[k]) === JSON.stringify(d[k]) ? QUELLEN_NAMEN[q] : undefined
  }
  const text = (k: "lieferant" | "beleg_nummer" | "mwst_nummer" | "iban" | "referenz") => (
    <Input
      size="small"
      disabled={fest}
      aria-invalid={markiert.has(k)}
      value={d[k] ?? ""}
      onChange={(e) => setze(k, (k === "lieferant" ? e.target.value : e.target.value || null) as never)}
    />
  )
  const datum = (k: "datum" | "faellig") => (
    <input
      type="date"
      className={`${eingabe} ${markiert.has(k) ? "border-ui-border-error" : ""}`}
      disabled={fest}
      value={d[k] ?? ""}
      onChange={(e) => setze(k, e.target.value || null)}
    />
  )
  const istPdf = beleg.datei.mime === "application/pdf"
  const kannSenden = kannBestaetigen(live) && (warnungen.length === 0 || warnungenGelesen)

  return (
    <div className="flex h-full min-h-0">
      {/* Original */}
      <div className="bg-ui-bg-subtle flex w-1/2 min-w-0 flex-col border-r">
        <div className="flex items-center justify-between px-4 py-2">
          <Text size="small" className="truncate">
            {beleg.datei.name}
          </Text>
          {dateiUrl && (
            <a className="txt-small text-ui-fg-interactive" href={dateiUrl} target="_blank" rel="noreferrer">
              In neuem Tab öffnen
            </a>
          )}
        </div>
        {!dateiUrl ? (
          <Text size="small" className="text-ui-fg-subtle p-4">
            Lade Datei …
          </Text>
        ) : istPdf ? (
          <iframe title="Beleg" src={dateiUrl} className="min-h-0 flex-1" />
        ) : (
          <div className="min-h-0 flex-1 overflow-auto p-2">
            <img src={dateiUrl} alt="Beleg" className="w-full" />
          </div>
        )}
      </div>

      {/* Felder */}
      <div className="flex w-1/2 min-w-0 flex-col">
        <div className="flex-1 overflow-y-auto p-6">
          <div className="mb-4 flex flex-col gap-y-1">
            {beleg.erkennung.hinweise.map((h) => (
              <Text key={h} size="xsmall" className="text-ui-fg-subtle">
                {h}
              </Text>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Feld label="Art">
              <Select value={d.art} onValueChange={(v) => setze("art", v as BelegArt)} disabled={fest}>
                <Select.Trigger>
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  {BELEG_ARTEN.map((a) => (
                    <Select.Item key={a} value={a}>
                      {BELEG_ART_NAMEN[a]}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </Feld>
            <Feld label="Absender / Lieferant" quelle={quelle("lieferant")} fehler={markiert.has("lieferant")}>
              {text("lieferant")}
            </Feld>
            <Feld label="Belegnummer" quelle={quelle("beleg_nummer")} fehler={markiert.has("beleg_nummer")}>
              {text("beleg_nummer")}
            </Feld>
            <Feld label="Belegdatum" quelle={quelle("datum")} fehler={markiert.has("datum")}>
              {datum("datum")}
            </Feld>
            <Feld label="Fällig am" quelle={quelle("faellig")} fehler={markiert.has("faellig")}>
              {datum("faellig")}
            </Feld>
            <Feld label="Währung" quelle={quelle("waehrung")} fehler={markiert.has("waehrung")}>
              <Select value={d.waehrung} onValueChange={(v) => setze("waehrung", v as Waehrung)} disabled={fest}>
                <Select.Trigger>
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  {WAEHRUNGEN.map((w) => (
                    <Select.Item key={w} value={w}>
                      {w}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </Feld>
            <Feld label="Total inkl. MWST" quelle={quelle("total")} fehler={markiert.has("total")}>
              <ZahlFeld wert={d.total} aendern={(n) => setze("total", n)} gesperrt={fest} fehler={markiert.has("total")} />
            </Feld>
            <Feld label="Netto (ohne MWST)" quelle={quelle("netto")}>
              <ZahlFeld wert={d.netto} aendern={(n) => setze("netto", n)} gesperrt={fest} />
            </Feld>
            {d.waehrung !== "CHF" && (
              <Feld label={`Kurs CHF pro 1 ${d.waehrung}`} fehler={markiert.has("kurs_chf")}>
                <ZahlFeld wert={d.kurs_chf} aendern={(n) => setze("kurs_chf", n)} gesperrt={fest} />
              </Feld>
            )}
            <Feld label="MWST-Nummer" quelle={quelle("mwst_nummer")} fehler={markiert.has("mwst_nummer")}>
              {text("mwst_nummer")}
            </Feld>
            <Feld label="IBAN" quelle={quelle("iban")} fehler={markiert.has("iban")}>
              {text("iban")}
            </Feld>
            <Feld label="Zahlungsreferenz" quelle={quelle("referenz")} fehler={markiert.has("referenz")}>
              {text("referenz")}
            </Feld>
          </div>

          {/* MWST-Zeilen */}
          <div className="mt-6">
            <div className="mb-2 flex items-center justify-between">
              <Heading level="h3">MWST</Heading>
              {!fest && (
                <Button
                  size="small"
                  variant="secondary"
                  onClick={() => setze("mwst", [...d.mwst, { satz: 8.1, basis: null, betrag: 0 }])}
                >
                  Satz hinzufügen
                </Button>
              )}
            </div>
            {d.mwst.map((z, i) => (
              <div key={i} className="mb-2 flex items-center gap-x-2">
                <ZahlFeld klein wert={z.satz} gesperrt={fest} aendern={(n) => setze("mwst", d.mwst.map((x, j) => (j === i ? { ...x, satz: n ?? 0 } : x)))} />
                <Text size="small">% auf</Text>
                <ZahlFeld wert={z.basis} gesperrt={fest} aendern={(n) => setze("mwst", d.mwst.map((x, j) => (j === i ? { ...x, basis: n } : x)))} />
                <Text size="small">=</Text>
                <ZahlFeld wert={z.betrag} gesperrt={fest} aendern={(n) => setze("mwst", d.mwst.map((x, j) => (j === i ? { ...x, betrag: n ?? 0 } : x)))} />
                {!fest && (
                  <Button size="small" variant="transparent" onClick={() => setze("mwst", d.mwst.filter((_, j) => j !== i))}>
                    <Trash />
                  </Button>
                )}
              </div>
            ))}
          </div>

          {/* Positionen */}
          <div className="mt-6">
            <div className="mb-2 flex items-center justify-between">
              <Heading level="h3">
                Positionen {quelle("positionen") && <Badge size="2xsmall" color="blue">{quelle("positionen")}</Badge>}
              </Heading>
              {!fest && (
                <Button
                  size="small"
                  variant="secondary"
                  onClick={() =>
                    setze("positionen", [
                      ...d.positionen,
                      { artikelnummer: null, bezeichnung: "", menge: 1, einzelpreis: null, betrag: null },
                    ])
                  }
                >
                  Position hinzufügen
                </Button>
              )}
            </div>
            {d.positionen.length > 0 && (
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>Art.-Nr.</Table.HeaderCell>
                    <Table.HeaderCell>Bezeichnung</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">Menge</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">Preis</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">Betrag</Table.HeaderCell>
                    <Table.HeaderCell />
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {d.positionen.map((p, i) => {
                    const neu = (t: Partial<typeof p>) =>
                      setze("positionen", d.positionen.map((x, j) => (j === i ? { ...x, ...t } : x)))
                    return (
                      <Table.Row key={i}>
                        <Table.Cell>
                          <input className={`${eingabe} w-28`} disabled={fest} value={p.artikelnummer ?? ""} onChange={(e) => neu({ artikelnummer: e.target.value || null })} />
                        </Table.Cell>
                        <Table.Cell>
                          <input className={eingabe} disabled={fest} value={p.bezeichnung} onChange={(e) => neu({ bezeichnung: e.target.value })} />
                        </Table.Cell>
                        <Table.Cell>
                          <ZahlFeld klein wert={p.menge} gesperrt={fest} aendern={(n) => neu({ menge: n })} />
                        </Table.Cell>
                        <Table.Cell>
                          <ZahlFeld klein wert={p.einzelpreis} gesperrt={fest} aendern={(n) => neu({ einzelpreis: n })} />
                        </Table.Cell>
                        <Table.Cell>
                          <ZahlFeld klein wert={p.betrag} gesperrt={fest} aendern={(n) => neu({ betrag: n })} />
                        </Table.Cell>
                        <Table.Cell>
                          {!fest && (
                            <Button size="small" variant="transparent" onClick={() => setze("positionen", d.positionen.filter((_, j) => j !== i))}>
                              <Trash />
                            </Button>
                          )}
                        </Table.Cell>
                      </Table.Row>
                    )
                  })}
                </Table.Body>
              </Table>
            )}
          </div>

          <div className="mt-6">
            <Feld label="Notiz">
              <Textarea disabled={fest} value={d.notiz ?? ""} onChange={(e) => setze("notiz", e.target.value || null)} />
            </Feld>
          </div>
        </div>

        {/* Prüfungen und Aktionen */}
        <div className="border-t p-6">
          <Heading level="h3" className="mb-2">
            Prüfungen
          </Heading>
          <Pruefliste pruefungen={live} />
          {fest ? (
            <Text size="small" className="text-ui-fg-subtle mt-4">
              Bestätigt am {new Date(beleg.bestaetigt_am!).toLocaleString("de-CH")} — nicht mehr änderbar.
              {beleg.akzeptierte_warnungen.length > 0 && ` Akzeptierte Warnungen: ${beleg.akzeptierte_warnungen.length}.`}
            </Text>
          ) : (
            <>
              {warnungen.length > 0 && kannBestaetigen(live) && (
                <div className="mt-4 flex items-center gap-x-2">
                  <Checkbox id="warnungen" checked={warnungenGelesen} onCheckedChange={(c) => setWarnungenGelesen(c === true)} />
                  <Label htmlFor="warnungen" size="small">
                    Ich habe die Warnungen geprüft und bestätige den Beleg trotzdem.
                  </Label>
                </div>
              )}
              <div className="mt-4 flex items-center justify-between">
                <Button
                  variant="danger"
                  size="small"
                  isLoading={verwerfen.isPending}
                  onClick={async () => {
                    const ja = await prompt({
                      title: "Entwurf verwerfen?",
                      description: "Der Entwurf und die hochgeladene Datei werden gelöscht.",
                      confirmText: "Verwerfen",
                      cancelText: "Abbrechen",
                    })
                    if (ja) verwerfen.mutate()
                  }}
                >
                  Verwerfen
                </Button>
                <div className="flex gap-x-2">
                  <Button variant="secondary" size="small" isLoading={speichern.isPending} onClick={() => speichern.mutate()}>
                    Entwurf speichern
                  </Button>
                  <Button size="small" disabled={!kannSenden} isLoading={bestaetigen.isPending} onClick={() => bestaetigen.mutate()}>
                    Bestätigen
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// -------------------------------------------------------------- Drop-Zone

function DropZone(props: { hochgeladen: (id: string) => void }) {
  const qc = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [ueber, setUeber] = useState(false)
  const [laeuft, setLaeuft] = useState<string | null>(null)

  async function hochladen(dateien: File[]) {
    let letzte: string | null = null
    for (const [i, f] of dateien.entries()) {
      setLaeuft(`${f.name} (${i + 1}/${dateien.length}) …`)
      try {
        const a = await sdk.client.fetch<Antwort>("/admin/belege", {
          method: "POST",
          body: { dateiname: f.name, inhalt_base64: await base64(f) },
        })
        letzte = a.beleg.id
      } catch (e) {
        toast.error(`${f.name}: ${fehlerText(e)}`)
      }
    }
    setLaeuft(null)
    qc.invalidateQueries({ queryKey: ["belege"] })
    if (dateien.length === 1 && letzte) props.hochgeladen(letzte)
    else if (letzte) toast.success("Belege hochgeladen — unter «Zu prüfen» öffnen.")
  }

  return (
    <div
      className={`m-6 flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 ${
        ueber ? "border-ui-border-interactive bg-ui-bg-highlight" : "border-ui-border-strong"
      }`}
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault()
        setUeber(true)
      }}
      onDragLeave={() => setUeber(false)}
      onDrop={(e) => {
        e.preventDefault()
        setUeber(false)
        hochladen([...e.dataTransfer.files])
      }}
    >
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept="application/pdf,image/jpeg,image/png,image/webp"
        onChange={(e) => {
          hochladen([...(e.target.files ?? [])])
          e.target.value = ""
        }}
      />
      <Text weight="plus">{laeuft ? `Lese ${laeuft}` : "Belege hierher ziehen oder klicken"}</Text>
      <Text size="small" className="text-ui-fg-subtle">
        PDF oder Foto (JPEG, PNG), max. 15 MB — Rechnungen, Lieferscheine, Zoll, Porto, Verpackung …
      </Text>
    </div>
  )
}

// -------------------------------------------------------------------- Seite

function BelegTabelle(props: { belege: BelegMeta[]; oeffnen: (id: string) => void }) {
  if (!props.belege.length)
    return (
      <Text size="small" className="text-ui-fg-subtle px-6 py-4">
        Keine Belege.
      </Text>
    )
  return (
    <Table>
      <Table.Header>
        <Table.Row>
          <Table.HeaderCell>Datum</Table.HeaderCell>
          <Table.HeaderCell>Absender</Table.HeaderCell>
          <Table.HeaderCell>Art</Table.HeaderCell>
          <Table.HeaderCell>Nummer</Table.HeaderCell>
          <Table.HeaderCell className="text-right">Betrag</Table.HeaderCell>
          <Table.HeaderCell>Datei</Table.HeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {props.belege.map((b) => (
          <Table.Row key={b.id} className="cursor-pointer" onClick={() => props.oeffnen(b.id)}>
            <Table.Cell>{datumText(b.datum)}</Table.Cell>
            <Table.Cell>{b.lieferant || "–"}</Table.Cell>
            <Table.Cell>{BELEG_ART_NAMEN[b.art]}</Table.Cell>
            <Table.Cell>{b.beleg_nummer ?? "–"}</Table.Cell>
            <Table.Cell className="text-right">{geld(b.total, b.waehrung)}</Table.Cell>
            <Table.Cell className="max-w-48 truncate">{b.dateiname}</Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table>
  )
}

const BelegePage = () => {
  const [offen, setOffen] = useState<string | null>(null)
  const { data, isLoading } = useQuery({
    queryKey: ["belege"],
    queryFn: () => sdk.client.fetch<{ belege: BelegMeta[] }>("/admin/belege"),
  })
  const belege = data?.belege ?? []
  const entwuerfe = belege.filter((b) => b.status === "entwurf")
  const bestaetigt = belege.filter((b) => b.status === "bestaetigt")

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h1">Belege</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Hochladen, automatisch vorausfüllen lassen, prüfen, bestätigen. Bestätigte Belege werden unverändert aufbewahrt.
        </Text>
      </div>
      <DropZone hochgeladen={setOffen} />
      <Tabs defaultValue="entwurf">
        <Tabs.List className="px-6 pt-4">
          <Tabs.Trigger value="entwurf">
            Zu prüfen {entwuerfe.length > 0 && <Badge size="2xsmall" className="ml-2">{entwuerfe.length}</Badge>}
          </Tabs.Trigger>
          <Tabs.Trigger value="bestaetigt">Bestätigt</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="entwurf" className="pt-2">
          {isLoading ? <Text className="px-6 py-4">Lade …</Text> : <BelegTabelle belege={entwuerfe} oeffnen={setOffen} />}
        </Tabs.Content>
        <Tabs.Content value="bestaetigt" className="pt-2">
          <BelegTabelle belege={bestaetigt} oeffnen={setOffen} />
        </Tabs.Content>
      </Tabs>

      <FocusModal open={offen !== null} onOpenChange={(o) => !o && setOffen(null)}>
        <FocusModal.Content>
          <FocusModal.Header>
            <FocusModal.Title>Beleg prüfen</FocusModal.Title>
          </FocusModal.Header>
          <FocusModal.Body className="min-h-0 flex-1 overflow-hidden">
            {offen && <BelegEditor key={offen} id={offen} schliessen={() => setOffen(null)} />}
          </FocusModal.Body>
        </FocusModal.Content>
      </FocusModal>
    </Container>
  )
}

export const config = defineRouteConfig({
  label: "Belege",
  icon: Receipt,
})

export default BelegePage
