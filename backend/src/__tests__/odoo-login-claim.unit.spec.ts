/**
 * Fehler in diesen Regeln erzeugen weder Fehlermeldung noch Logeintrag, siehe
 * src/lib/odoo-login-claim.ts.
 */

import { decideClaim, isOdooImport, odooPartnerIdOf } from "../lib/odoo-login-claim"

const IMPORTIERT = { id: "cus_import", hasAccount: false }
const REGISTRIERT = { id: "cus_selbst", hasAccount: true }

describe("isOdooImport", () => {
  it("erkennt beide Marker — die zwei Importwege setzen unterschiedliche", () => {
    // import-customers.ts schreibt `source`, prepare-odoo-logins.ts zusätzlich `imported_from`.
    expect(isOdooImport({ source: "odoo" })).toBe(true)
    expect(isOdooImport({ imported_from: "odoo" })).toBe(true)
    expect(isOdooImport({ source: "odoo", imported_from: "odoo" })).toBe(true)
  })

  it("erkennt alles andere nicht als Import", () => {
    expect(isOdooImport({ source: "shopify" })).toBe(false)
    expect(isOdooImport({})).toBe(false)
    expect(isOdooImport(null)).toBe(false)
    expect(isOdooImport(undefined)).toBe(false)
  })
})

describe("odooPartnerIdOf", () => {
  it("macht aus Zahl und Zeichenkette denselben Vergleichswert", () => {
    // import-customers.ts legt die ID als Zahl ab, dieses Modul als String.
    expect(odooPartnerIdOf({ odoo_partner_id: 4711 })).toBe("4711")
    expect(odooPartnerIdOf({ odoo_partner_id: "4711" })).toBe("4711")
    expect(odooPartnerIdOf({ odoo_partner_id: 4711 })).toBe(
      odooPartnerIdOf({ odoo_partner_id: "4711" }),
    )
  })

  it("gibt null, wo keine ID steht", () => {
    expect(odooPartnerIdOf({ odoo_partner_id: null })).toBeNull()
    expect(odooPartnerIdOf({ odoo_partner_id: "" })).toBeNull()
    expect(odooPartnerIdOf({})).toBeNull()
    expect(odooPartnerIdOf(null)).toBeNull()
  })

  it("behandelt 0 als gueltige ID — Odoo-IDs beginnen zwar bei 1, aber raten wollen wir nicht", () => {
    expect(odooPartnerIdOf({ odoo_partner_id: 0 })).toBe("0")
  })
})

describe("decideClaim", () => {
  it("legt neu an, wenn es zur Adresse noch gar nichts gibt", () => {
    expect(
      decideClaim({ imported: null, registered: null, identity: null }),
    ).toEqual({ action: "create" })
  })

  it("übernimmt den importierten Datensatz, statt einen zweiten anzulegen", () => {
    // Eine Neuanlage wäre erlaubt, weil (email, false) und (email, true) den Unique-Index nicht
    // verletzen, und würde die Bestellhistorie vom Konto abhängen.
    expect(
      decideClaim({ imported: IMPORTIERT, registered: null, identity: null }),
    ).toEqual({ action: "claim", customerId: "cus_import", setHasAccount: true })
  })

  it("zieht has_account nach, aber nur wenn es fehlt", () => {
    const schonKonto = decideClaim({
      imported: null,
      registered: REGISTRIERT,
      identity: null,
    })
    expect(schonKonto).toEqual({
      action: "claim",
      customerId: "cus_selbst",
      setHasAccount: false,
    })
  })

  it("verknüpft eine vorhandene, aber unbeanspruchte Identität, statt sie zu überschreiben", () => {
    // Eine Identität mit leerem app_metadata überschreibt register() ohne Bestätigung mit einem
    // neuen Passwort. Nur das Verknüpfen schliesst diese Lücke.
    expect(
      decideClaim({
        imported: IMPORTIERT,
        registered: null,
        identity: { authIdentityId: "au_1", customerId: null },
      }),
    ).toEqual({ action: "link", customerId: "cus_import", authIdentityId: "au_1" })
  })

  it("lässt in Ruhe, was schon anmeldefähig ist — das Script muss wiederholbar sein", () => {
    expect(
      decideClaim({
        imported: IMPORTIERT,
        registered: null,
        identity: { authIdentityId: "au_1", customerId: "cus_import" },
      }),
    ).toEqual({ action: "skip", reason: "bereits-anmeldefaehig" })

    // Auch ohne gefundenen Kundendatensatz: Massgeblich ist die Verknüpfung.
    expect(
      decideClaim({
        imported: null,
        registered: null,
        identity: { authIdentityId: "au_1", customerId: "cus_x" },
      }),
    ).toEqual({ action: "skip", reason: "bereits-anmeldefaehig" })
  })

  it("meldet zwei Datensätze zur selben Adresse, statt zu raten", () => {
    // Entsteht, wenn sich jemand nach dem Import selbst registriert hat.
    expect(
      decideClaim({ imported: IMPORTIERT, registered: REGISTRIERT, identity: null }),
    ).toEqual({ action: "conflict", reason: "doppelter-kunde" })
  })

  it("meldet die Dublette AUCH DANN, wenn die Anmeldung längst funktioniert", () => {
    // Die Anmeldung funktioniert, aber die Bestellhistorie hängt an der zweiten Zeile. Eine
    // Erfolgsprüfung vor der Dublettenprüfung meldete hier «alles in Ordnung».
    expect(
      decideClaim({
        imported: IMPORTIERT,
        registered: REGISTRIERT,
        identity: { authIdentityId: "au_1", customerId: REGISTRIERT.id },
      }),
    ).toEqual({ action: "conflict", reason: "doppelter-kunde" })
  })

  it("meldet keinen Konflikt, wenn beide Treffer derselbe Datensatz sind", () => {
    const selbe = { id: "cus_1", hasAccount: true }
    expect(
      decideClaim({ imported: selbe, registered: selbe, identity: null }),
    ).toEqual({ action: "claim", customerId: "cus_1", setHasAccount: false })
  })

  it("bevorzugt den registrierten Datensatz, wenn nur einer da ist", () => {
    const d = decideClaim({
      imported: null,
      registered: REGISTRIERT,
      identity: { authIdentityId: "au_1", customerId: null },
    })
    expect(d).toEqual({
      action: "link",
      customerId: "cus_selbst",
      authIdentityId: "au_1",
    })
  })
})
