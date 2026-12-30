import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { dateityp } from "../lib/belege/ablage"
import { BelegDienst, BelegFehler, heuteZuerich } from "../lib/belege/dienst"
import { erkenneBeleg, type ErkennungsHelfer } from "../lib/belege/erkennen"
import { absenderSchluessel, kannBestaetigen, pruefeBeleg, pruefeDuplikate } from "../lib/belege/pruefungen"
import { ibanGueltig, istQrIban, qrReferenzGueltig, scorGueltig, uidGueltig } from "../lib/belege/pruefziffern"
import { leseQrRechnung, mwstAusTotal, swicoFelder } from "../lib/belege/qr-rechnung"
import { betragAusText, datumAusText, leseText } from "../lib/belege/text-heuristik"
import { leereDaten, type BelegDaten } from "../lib/belege/typen"
import { leseCii } from "../lib/belege/zugferd"

// Beispielwerte aus den Swiss Implementation Guidelines / Swico-Spezifikation.
const QR_IBAN = "CH4431999123000889012"
const IBAN = "CH5800791123000889012"
const QR_REF = "210000000003139471430009017"

function spc(o: { iban?: string; betrag?: string; waehrung?: string; refTyp?: string; ref?: string; infos?: string } = {}) {
  return [
    "SPC", "0200", "1",
    o.iban ?? QR_IBAN,
    "S", "Hemag Nova AG", "Industriestrasse", "12", "8000", "Zürich", "CH",
    "", "", "", "", "", "", "",
    o.betrag ?? "1949.75",
    o.waehrung ?? "CHF",
    "S", "jibbit GmbH", "Weg", "1", "3000", "Bern", "CH",
    o.refTyp ?? "QRR",
    o.ref ?? QR_REF,
    "Rechnung 10201409",
    "EPD",
    o.infos ?? "//S1/10/10201409/11/251215/30/106017086/32/8.1/40/0:30",
  ].join("\r\n")
}

function daten(t: Partial<BelegDaten> = {}): BelegDaten {
  return {
    ...leereDaten(),
    art: "lieferantenrechnung",
    lieferant: "Hemag Nova AG",
    beleg_nummer: "R-1",
    datum: "2025-12-15",
    total: 108.1,
    netto: 100,
    mwst: [{ satz: 8.1, basis: 100, betrag: 8.1 }],
    mwst_nummer: "CHE-106.017.086 MWST",
    ...t,
  }
}

const KONTEXT = { heute: "2025-12-20", qr: null }

describe("Prüfziffern", () => {
  it("IBAN, QR-IBAN, QR-Referenz, RF-Referenz und UID", () => {
    expect(ibanGueltig(IBAN)).toBe(true)
    expect(ibanGueltig("CH5800791123000889013")).toBe(false)
    expect(istQrIban(QR_IBAN)).toBe(true)
    expect(istQrIban(IBAN)).toBe(false)
    expect(qrReferenzGueltig(QR_REF)).toBe(true)
    expect(qrReferenzGueltig("210000000003139471430009018")).toBe(false)
    expect(scorGueltig("RF18 5390 0754 7034")).toBe(true)
    expect(scorGueltig("RF19 5390 0754 7034")).toBe(false)
    expect(uidGueltig("CHE-106.017.086 MWST")).toBe(true)
    expect(uidGueltig("CHE-109.322.551")).toBe(true)
    expect(uidGueltig("CHE-106.017.087")).toBe(false)
  })
})

describe("QR-Rechnung", () => {
  it("liest Betrag, IBAN, Referenz und Swico-S1", () => {
    const qr = leseQrRechnung(spc())!
    expect(qr).toMatchObject({
      iban: QR_IBAN,
      glaeubiger: "Hemag Nova AG",
      betrag: 1949.75,
      waehrung: "CHF",
      referenz_typ: "QRR",
      referenz: QR_REF,
      mitteilung: "Rechnung 10201409",
    })
    expect(qr.rechnung).toMatchObject({
      nummer: "10201409",
      datum: "2025-12-15",
      mwst_nummer: "106017086",
      zahlungsfrist_tage: 30,
    })
  })

  it("ohne Betrag (offen) und mit LF-Zeilenenden", () => {
    const qr = leseQrRechnung(spc({ betrag: "", refTyp: "NON", ref: "", iban: IBAN, infos: "" }).replace(/\r\n/g, "\n"))!
    expect(qr.betrag).toBeNull()
    expect(qr.referenz).toBeNull()
    expect(qr.rechnung).toBeNull()
  })

  it("verwirft Fremdes", () => {
    expect(leseQrRechnung("https://example.com")).toBeNull()
    expect(leseQrRechnung(spc().replace("EPD", "XXX"))).toBeNull()
    expect(leseQrRechnung(spc({ waehrung: "USD" }))).toBeNull()
  })

  it("S1: maskierte Schrägstriche und MWST-Zeilen mit Basis", () => {
    const f = swicoFelder("//S1/10/X\\/1/32/8.1:1000;2.6:51.8")
    expect(f.get("10")).toBe("X/1")
    const qr = leseQrRechnung(spc({ infos: "//S1/32/8.1:1000;2.6:50" }))!
    expect(qr.rechnung!.mwst).toEqual([
      { satz: 8.1, basis: 1000, betrag: 81 },
      { satz: 2.6, basis: 50, betrag: 1.3 },
    ])
  })

  it("ein einziger Satz wird aus dem Total aufgelöst", () => {
    expect(mwstAusTotal([{ satz: 8.1, basis: null, betrag: NaN }], 108.1)).toEqual([
      { satz: 8.1, basis: 100, betrag: 8.1 },
    ])
  })
})

const CII = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:x" xmlns:udt="urn:y">
  <rsm:ExchangedDocument>
    <ram:ID>RE-2025-0815</ram:ID>
    <ram:TypeCode>380</ram:TypeCode>
    <ram:IssueDateTime><udt:DateTimeString format="102">20251210</udt:DateTimeString></ram:IssueDateTime>
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:SpecifiedTradeProduct><ram:SellerAssignedID>PURIZE-098</ram:SellerAssignedID><ram:Name>Purize Filter &amp; Co</ram:Name></ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>5.00</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="H87">20</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeSettlement>
        <ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:RateApplicablePercent>19</ram:RateApplicablePercent></ram:ApplicableTradeTax>
        <ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>100.00</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty>
        <ram:Name>Knistermann GmbH</ram:Name>
        <ram:SpecifiedTaxRegistration><ram:ID schemeID="FC">123/456</ram:ID></ram:SpecifiedTaxRegistration>
        <ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">DE123456789</ram:ID></ram:SpecifiedTaxRegistration>
      </ram:SellerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:PaymentReference>RE-2025-0815</ram:PaymentReference>
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
      <ram:SpecifiedTradeSettlementPaymentMeans><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>DE89370400440532013000</ram:IBANID></ram:PayeePartyCreditorFinancialAccount></ram:SpecifiedTradeSettlementPaymentMeans>
      <ram:ApplicableTradeTax><ram:CalculatedAmount>19.00</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode><ram:BasisAmount>100.00</ram:BasisAmount><ram:RateApplicablePercent>19</ram:RateApplicablePercent></ram:ApplicableTradeTax>
      <ram:SpecifiedTradePaymentTerms><ram:DueDateDateTime><udt:DateTimeString format="102">20251224</udt:DateTimeString></ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>100.00</ram:LineTotalAmount>
        <ram:TaxBasisTotalAmount>100.00</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="EUR">19.00</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>119.00</ram:GrandTotalAmount>
        <ram:DuePayableAmount>119.00</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`

describe("E-Rechnung (ZUGFeRD/Factur-X)", () => {
  it("liest Kopf, Steuer (nur Kopfebene) und Positionen", () => {
    expect(leseCii(CII)).toEqual({
      lieferant: "Knistermann GmbH",
      beleg_nummer: "RE-2025-0815",
      datum: "2025-12-10",
      faellig: "2025-12-24",
      waehrung: "EUR",
      total: 119,
      netto: 100,
      mwst: [{ satz: 19, basis: 100, betrag: 19 }],
      mwst_nummer: "DE123456789",
      iban: "DE89370400440532013000",
      referenz: "RE-2025-0815",
      positionen: [
        { artikelnummer: "PURIZE-098", bezeichnung: "Purize Filter & Co", menge: 20, einzelpreis: 5, betrag: 100 },
      ],
    })
  })

  it("ignoriert anderes XML", () => {
    expect(leseCii("<Invoice/>")).toBeNull()
  })
})

describe("Text-Heuristik", () => {
  it("Beträge und Daten in Schweizer und deutscher Schreibweise", () => {
    expect(betragAusText("1'234.50")).toBe(1234.5)
    expect(betragAusText("1 234.50")).toBe(1234.5)
    expect(betragAusText("1.234,56")).toBe(1234.56)
    expect(betragAusText("12,5")).toBe(12.5)
    expect(betragAusText("abc")).toBeNull()
    expect(datumAusText("Datum 15.12.2025")).toBe("2025-12-15")
    expect(datumAusText("1.2.25")).toBe("2025-02-01")
    expect(datumAusText("31.02.2025")).toBeNull()
  })

  it("Post-Rechnung mit Zahlteil", () => {
    const t = leseText(`Die Schweizerische Post AG
      Rechnungsnummer: 4711-22  Rechnungsdatum: 03.12.2025
      MWST-Nr. CHE-109.322.551 MWST
      Zwischentotal CHF 90.00  Total inkl. MWST CHF 97.30
      Zahlteil  Konto / Zahlbar an  CH44 3199 9123 0008 8901 2
      Referenz  21 00000 00003 13947 14300 09017
      Währung Betrag CHF 97.30`)
    expect(t).toMatchObject({
      art: "versand",
      lieferant: "Post CH AG",
      beleg_nummer: "4711-22",
      datum: "2025-12-03",
      mwst_nummer: "CHE-109.322.551 MWST",
      iban: QR_IBAN,
      referenz: QR_REF,
      waehrung: "CHF",
      total: 97.3,
    })
  })

  it("Zoll vor Post (Post verrechnet Einfuhrsteuer)", () => {
    expect(leseText("Die Schweizerische Post — Verzollung: Einfuhrsteuer 8.1 %").art).toBe("zoll")
  })
})

describe("Prüfungen", () => {
  it("stimmiger Beleg: keine Fehler, keine Warnungen", () => {
    expect(pruefeBeleg(daten(), KONTEXT).filter((p) => p.stufe !== "info")).toEqual([])
  })

  it("Netto + MWST ≠ Total", () => {
    const p = pruefeBeleg(daten({ total: 110 }), KONTEXT)
    expect(p).toContainEqual(expect.objectContaining({ stufe: "fehler", feld: "total" }))
    expect(kannBestaetigen(p)).toBe(false)
  })

  it("5-Rappen-Rundung bei CHF ist erlaubt", () => {
    expect(kannBestaetigen(pruefeBeleg(daten({ total: 108.1 + 0.04 }), KONTEXT))).toBe(true)
  })

  it("MWST-Betrag passt nicht zum Satz", () => {
    const p = pruefeBeleg(daten({ mwst: [{ satz: 8.1, basis: 100, betrag: 7.7 }], total: 107.7 }), KONTEXT)
    expect(p).toContainEqual(expect.objectContaining({ stufe: "fehler", feld: "mwst" }))
  })

  it("alter Satz 7.7 % nach 2024 ist unüblich, davor nicht", () => {
    const z = { mwst: [{ satz: 7.7, basis: 100, betrag: 7.7 }], total: 107.7 }
    expect(pruefeBeleg(daten(z), KONTEXT)).toContainEqual(expect.objectContaining({ stufe: "warnung", feld: "mwst" }))
    expect(
      pruefeBeleg(daten({ ...z, datum: "2023-11-01" }), { ...KONTEXT, heute: "2024-01-15" }).filter((p) => p.feld === "mwst")
    ).toEqual([])
  })

  it("Datum in der Zukunft, Fälligkeit vor Datum, ungültige MWST-Nummer und IBAN", () => {
    const p = pruefeBeleg(
      daten({ datum: "2026-01-05", faellig: "2026-01-01", mwst_nummer: "CHE-106.017.087", iban: "CH5800791123000889013" }),
      KONTEXT
    )
    const felder = p.filter((x) => x.stufe === "fehler").map((x) => x.feld)
    expect(felder).toEqual(expect.arrayContaining(["datum", "faellig", "mwst_nummer", "iban"]))
  })

  it("QR-IBAN ohne QR-Referenz ist ein Fehler", () => {
    const p = pruefeBeleg(daten({ iban: QR_IBAN, referenz: null }), KONTEXT)
    expect(p).toContainEqual(expect.objectContaining({ stufe: "fehler", feld: "referenz" }))
  })

  it("Abweichung vom QR-Code ist ein Fehler", () => {
    const qr = leseQrRechnung(spc({ betrag: "108.10" }))!
    expect(kannBestaetigen(pruefeBeleg(daten(), { ...KONTEXT, qr }))).toBe(true)
    const p = pruefeBeleg(daten({ total: 108.15, mwst: [{ satz: 8.1, basis: 100, betrag: 8.1 }] }), { ...KONTEXT, qr })
    expect(p).toContainEqual(expect.objectContaining({ stufe: "fehler", feld: "total" }))
  })

  it("Positionen, die nicht aufgehen, und Fremdwährung ohne Kurs warnen", () => {
    const p = pruefeBeleg(
      daten({
        waehrung: "EUR",
        mwst_nummer: "DE123456789",
        mwst: [{ satz: 19, basis: 100, betrag: 19 }],
        total: 119,
        positionen: [{ artikelnummer: "A", bezeichnung: "x", menge: 2, einzelpreis: 30, betrag: 60 }],
      }),
      KONTEXT
    )
    expect(p).toContainEqual(expect.objectContaining({ stufe: "warnung", feld: "positionen" }))
    expect(p).toContainEqual(expect.objectContaining({ stufe: "warnung", feld: "kurs_chf" }))
    expect(p).toContainEqual(expect.objectContaining({ stufe: "info", feld: null }))
  })

  it("Lieferschein braucht keinen Betrag", () => {
    const p = pruefeBeleg(
      daten({ art: "lieferschein", total: null, netto: null, mwst: [], positionen: [{ artikelnummer: "A", bezeichnung: "x", menge: 1, einzelpreis: null, betrag: null }] }),
      KONTEXT
    )
    expect(kannBestaetigen(p)).toBe(true)
  })

  it("Duplikate: Datei, Belegnummer, Referenz, Betrag+Datum", () => {
    const andere = [
      { id: "a", sha256: "s1", daten: daten({ lieferant: "HEMAG NOVA" }) },
      { id: "b", sha256: "s2", daten: daten({ beleg_nummer: "R-2", referenz: QR_REF }) },
      { id: "c", sha256: "s3", daten: daten({ beleg_nummer: "R-3" }) },
    ]
    expect(absenderSchluessel("Hemag Nova AG")).toBe(absenderSchluessel("HEMAG NOVA"))
    const p = pruefeDuplikate(daten({ referenz: QR_REF }), { id: null, sha256: "s1" }, andere)
    expect(p.map((x) => [x.stufe, x.feld])).toEqual([
      ["fehler", "datei"],
      ["fehler", "referenz"],
      ["warnung", "total"],
    ])
    expect(pruefeDuplikate(daten({ beleg_nummer: "R-3" }), { id: null, sha256: "neu" }, andere)).toContainEqual(
      expect.objectContaining({ stufe: "fehler", feld: "beleg_nummer" })
    )
  })
})

describe("Erkennung", () => {
  const helfer = (o: Partial<ErkennungsHelfer> = {}): ErkennungsHelfer => ({
    lesePdf: async () => ({ seiten: [], anhaenge: [], bilder: [] }),
    qrAusBild: async () => null,
    qrAusRohbild: async () => null,
    ...o,
  })

  it("PDF: QR-Code schlägt Text, S1 liefert Nummer, Datum, MWST und Fälligkeit", async () => {
    const e = await erkenneBeleg(
      Buffer.from("%PDF-"),
      "application/pdf",
      helfer({
        lesePdf: async () => ({
          seiten: ["Hemag Nova AG Rechnung Nr. FALSCH Total CHF 999.00 Datum 01.12.2025 und noch etwas Text"],
          anhaenge: [],
          bilder: [{ daten: new Uint8Array(4), breite: 1, hoehe: 1 }],
        }),
        qrAusRohbild: async () => spc(),
      })
    )
    expect(e.daten).toMatchObject({
      art: "lieferantenrechnung",
      lieferant: "Hemag Nova AG",
      beleg_nummer: "10201409",
      datum: "2025-12-15",
      faellig: "2026-01-14",
      total: 1949.75,
      iban: QR_IBAN,
      referenz: QR_REF,
      mwst_nummer: "CHE-106.017.086 MWST",
      mwst: [{ satz: 8.1, basis: 1803.65, betrag: 146.1 }],
    })
    expect(e.quellen.total).toBe("qr")
    expect(e.textebene).toBe(true)
    expect(kannBestaetigen(pruefeBeleg(e.daten, { heute: "2025-12-20", qr: e.qr }))).toBe(true)
  })

  it("PDF mit E-Rechnung im Anhang", async () => {
    const e = await erkenneBeleg(
      Buffer.from("%PDF-"),
      "application/pdf",
      helfer({
        lesePdf: async () => ({
          seiten: [""],
          anhaenge: [{ name: "factur-x.xml", daten: new TextEncoder().encode(CII) }],
          bilder: [],
        }),
      })
    )
    expect(e.daten.art).toBe("lieferantenrechnung")
    expect(e.daten.positionen).toHaveLength(1)
    expect(e.quellen.positionen).toBe("zugferd")
    expect(e.textebene).toBe(false)
  })

  it("Foto ohne QR-Code: leerer Entwurf mit Hinweis", async () => {
    const e = await erkenneBeleg(Buffer.from([0xff, 0xd8, 0xff]), "image/jpeg", helfer())
    expect(e.daten).toEqual(leereDaten())
    expect(e.hinweise.join(" ")).toMatch(/Foto/)
  })
})

describe("Dienst und Ablage", () => {
  let dir: string
  const pdf = (s: string) => Buffer.from(`%PDF-1.7 ${s}`)
  const jetzt = () => new Date("2025-12-20T10:00:00Z")
  const helfer: ErkennungsHelfer = {
    lesePdf: async (b) => ({ seiten: [b.toString("latin1")], anhaenge: [], bilder: [] }),
    qrAusBild: async () => null,
    qrAusRohbild: async () => null,
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "belege-"))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it("erkennt den Dateityp am Inhalt", () => {
    expect(dateityp(pdf(""))).toBe("application/pdf")
    expect(dateityp(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg")
    expect(dateityp(Buffer.from("<html>"))).toBeNull()
  })

  it("Hochladen → Entwurf; gleiche Datei → 409; fremder Typ → 400", async () => {
    const d = new BelegDienst(dir, helfer, jetzt)
    const { beleg } = await d.hochladen({ name: "a.pdf", inhalt: pdf("Rechnung") }, "user_1")
    expect(beleg.status).toBe("entwurf")
    expect(beleg.hochgeladen_von).toBe("user_1")
    expect(await readdir(join(dir, "dateien"))).toEqual([`${beleg.datei.sha256}.pdf`])

    await expect(d.hochladen({ name: "b.pdf", inhalt: pdf("Rechnung") }, null)).rejects.toMatchObject({
      status: 409,
      beleg_id: beleg.id,
    })
    await expect(d.hochladen({ name: "x.html", inhalt: Buffer.from("<html>") }, null)).rejects.toBeInstanceOf(BelegFehler)
  })

  it("Bestätigen: Fehler sperren, Warnungen müssen akzeptiert sein, danach unveränderlich", async () => {
    const d = new BelegDienst(dir, helfer, jetzt)
    const { beleg } = await d.hochladen({ name: "a.pdf", inhalt: pdf("x") }, null)

    await expect(d.bestaetigen(beleg.id, daten({ total: 999 }), [], null)).rejects.toMatchObject({ status: 422 })

    const mitWarnung = daten({ beleg_nummer: null })
    await expect(d.bestaetigen(beleg.id, mitWarnung, [], null)).rejects.toThrow(/Warnungen/)
    const { pruefungen } = await d.speichern(beleg.id, mitWarnung)
    const warnungen = pruefungen.filter((p) => p.stufe === "warnung").map((p) => p.text)
    expect(warnungen).toHaveLength(1)

    const fertig = await d.bestaetigen(beleg.id, mitWarnung, warnungen, "user_2")
    expect(fertig.beleg).toMatchObject({ status: "bestaetigt", bestaetigt_von: "user_2", akzeptierte_warnungen: warnungen })

    await expect(d.speichern(beleg.id, daten())).rejects.toMatchObject({ status: 409 })
    await expect(d.verwerfen(beleg.id)).rejects.toMatchObject({ status: 409 })
  })

  it("Verwerfen löscht Entwurf und Original", async () => {
    const d = new BelegDienst(dir, helfer, jetzt)
    const { beleg } = await d.hochladen({ name: "a.pdf", inhalt: pdf("y") }, null)
    await d.verwerfen(beleg.id)
    expect(await d.liste()).toEqual([])
    expect(await readdir(join(dir, "dateien"))).toEqual([])
    await expect(d.details(beleg.id)).rejects.toMatchObject({ status: 404 })
  })

  it("Duplikat über die Belegnummer wird beim zweiten Beleg gemeldet", async () => {
    const d = new BelegDienst(dir, helfer, jetzt)
    const a = await d.hochladen({ name: "a.pdf", inhalt: pdf("1") }, null)
    await d.bestaetigen(a.beleg.id, daten(), [], null)
    const b = await d.hochladen({ name: "b.pdf", inhalt: pdf("2") }, null)
    const { pruefungen } = await d.speichern(b.beleg.id, daten())
    expect(pruefungen).toContainEqual(expect.objectContaining({ stufe: "fehler", feld: "beleg_nummer" }))
  })

  it("heute in Zürcher Zeit", () => {
    expect(heuteZuerich(new Date("2025-12-31T23:30:00Z"))).toBe("2026-01-01")
  })
})
