import { Modules } from "@medusajs/framework/utils"

import middlewares from "../api/middlewares"
import {
  ADMIN_SITZUNG_MS,
  MFA_WAR_AKTIV,
  schuetzeMfaVerwaltung,
  verlangeZweitenFaktor,
} from "../lib/admin-mfa"

const JETZT = Date.now()
const vor = (ms: number) => new Date(JETZT - ms).toISOString()
const MINUTE = 60_000

const FAKTOR = { id: "authmfa_1", status: "enabled", created_at: vor(60 * MINUTE), updated_at: vor(0) }
const KONTO = {
  id: "authid_1",
  app_metadata: { user_id: "user_1" } as Record<string, unknown>,
  provider_identities: [{ provider: "emailpass", updated_at: vor(120 * MINUTE) }],
}
/** Mit Passwort und zweitem Faktor angemeldet. */
const VOLL = {
  actor_type: "user",
  actor_id: "user_1",
  auth_identity_id: "authid_1",
  mfa_enabled: true,
  mfa_challenge_completed_at: vor(MINUTE) as string | null,
}

type Fall = {
  kontext?: Record<string, unknown>
  konto?: Record<string, unknown> | null
  faktor?: Record<string, unknown> | null
  method?: string
  url?: string
  body?: unknown
}

async function rufe(
  handler: typeof verlangeZweitenFaktor,
  { kontext, konto = KONTO, faktor = FAKTOR, method = "GET", url = "/admin/products", body }: Fall
) {
  const auth = {
    listAuthIdentities: jest.fn().mockResolvedValue(konto ? [konto] : []),
    listAuthMfa: jest.fn().mockResolvedValue(faktor ? [faktor] : []),
    updateAuthIdentities: jest.fn(),
  }
  const next = jest.fn()
  const res: any = { setHeader: jest.fn(), json: jest.fn() }
  res.status = jest.fn().mockReturnValue(res)
  const req: any = {
    method,
    originalUrl: url,
    path: url.split("?")[0].replace(/^\/(admin|auth\/mfa)/i, "") || "/",
    body,
    auth_context: kontext,
    scope: { resolve: (name: string) => (name === Modules.AUTH ? auth : undefined) },
  }
  await handler(req, res, next)
  return { offen: next.mock.calls.length === 1, status: res.status.mock.calls[0]?.[0], auth }
}

const admin = (fall: Fall) => rufe(verlangeZweitenFaktor, fall)
const mfa = (fall: Fall) => rufe(schuetzeMfaVerwaltung, { url: "/auth/mfa/factors", ...fall })

describe("Sperre vor /admin", () => {
  it("öffnet nur mit bestandenem zweitem Faktor", async () => {
    expect(await admin({ kontext: VOLL })).toMatchObject({ offen: true })
  })

  it.each<[string, Fall]>([
    ["ohne Anmeldung", { kontext: undefined }],
    ["Konto ohne Faktor", { kontext: { ...VOLL, mfa_challenge_completed_at: null }, faktor: null }],
    ["Token ohne bestandene Prüfung", { kontext: { ...VOLL, mfa_challenge_completed_at: null } }],
    ["Token von vor dem Einrichten", { kontext: { ...VOLL, mfa_enabled: false, mfa_challenge_completed_at: undefined } }],
    ["halb angemeldet, noch ohne actor_id", { kontext: { ...VOLL, actor_id: "" } }],
    ["unlesbarer Zeitpunkt", { kontext: { ...VOLL, mfa_challenge_completed_at: "ja" } }],
    ["Prüfung zu lange her", { kontext: { ...VOLL, mfa_challenge_completed_at: vor(ADMIN_SITZUNG_MS + MINUTE) }, faktor: { ...FAKTOR, created_at: vor(ADMIN_SITZUNG_MS * 2) }, konto: { ...KONTO, provider_identities: [] } }],
    ["Faktor seither abgeschaltet", { kontext: VOLL, faktor: null }],
    ["Faktor seither neu eingerichtet", { kontext: VOLL, faktor: { ...FAKTOR, created_at: vor(0) } }],
    ["Passwort seither geändert", { kontext: VOLL, konto: { ...KONTO, provider_identities: [{ updated_at: vor(0) }] } }],
    ["Änderungszeit fehlt", { kontext: VOLL, faktor: { id: "authmfa_1", status: "enabled" } }],
    ["Konto gelöscht", { kontext: VOLL, konto: null }],
    ["Admin vom Konto getrennt", { kontext: VOLL, konto: { ...KONTO, app_metadata: { user_id: null } } }],
    ["Konto gehört einem anderen Admin", { kontext: VOLL, konto: { ...KONTO, app_metadata: { user_id: "user_2" } } }],
    ["Kunde", { kontext: { ...VOLL, actor_type: "customer" } }],
  ])("bleibt zu: %s", async (_, fall) => {
    expect(await admin(fall)).toMatchObject({ offen: false, status: 401 })
  })

  it("lässt eine Prüfung kurz vor Ablauf noch gelten", async () => {
    const alt = { ...FAKTOR, created_at: vor(ADMIN_SITZUNG_MS * 2) }
    const kontext = { ...VOLL, mfa_challenge_completed_at: vor(ADMIN_SITZUNG_MS - MINUTE) }
    expect(await admin({ kontext, faktor: alt, konto: { ...KONTO, provider_identities: [] } })).toMatchObject({ offen: true })
  })

  it("behält die Sitzung, in der das Passwort geändert wurde, aber nicht länger als sonst", async () => {
    const konto = { ...KONTO, provider_identities: [{ updated_at: vor(MINUTE / 2) }] }
    const kontext = { ...VOLL, passwort_geaendert_am: vor(MINUTE / 2) }
    expect(await admin({ kontext, konto })).toMatchObject({ offen: true })

    for (const zu of [
      { kontext, konto: { ...KONTO, provider_identities: [{ updated_at: vor(0) }] } },
      { kontext, konto, faktor: { ...FAKTOR, created_at: vor(0), updated_at: vor(0) } },
      { kontext: { ...kontext, mfa_challenge_completed_at: null }, konto },
      { kontext: { ...kontext, mfa_challenge_completed_at: vor(ADMIN_SITZUNG_MS + MINUTE) }, konto },
    ]) {
      expect(await admin(zu)).toMatchObject({ offen: false, status: 401 })
    }
  })

  it("lässt geheime API-Schlüssel durch, die Medusa schon geprüft hat", async () => {
    expect(await admin({ kontext: { actor_type: "api-key", actor_id: "apk_1" } })).toMatchObject({ offen: true })
  })

  it("öffnet nicht, wenn die Datenbank ausfällt", async () => {
    const next = jest.fn()
    const auth = {
      listAuthIdentities: jest.fn().mockRejectedValue(new Error("weg")),
      listAuthMfa: jest.fn().mockResolvedValue([FAKTOR]),
    }
    const req: any = { method: "GET", originalUrl: "/admin/products", auth_context: VOLL, scope: { resolve: () => auth } }
    await expect(verlangeZweitenFaktor(req, {} as any, next)).rejects.toThrow("weg")
    expect(next).not.toHaveBeenCalled()
  })

  const OHNE_FAKTOR: Fall = { kontext: { ...VOLL, mfa_challenge_completed_at: null }, faktor: null }

  it.each(["/admin/users/me", "/admin/modules"])("gibt einem Konto ohne Faktor zum Einrichten %s", async (url) => {
    expect(await admin({ ...OHNE_FAKTOR, url })).toMatchObject({ offen: true })
    // Mit Faktor, aber ohne Prüfung, gibt es auch das nicht.
    expect(await admin({ ...OHNE_FAKTOR, faktor: FAKTOR, url })).toMatchObject({ offen: false })
    expect(await admin({ kontext: undefined, url })).toMatchObject({ offen: false })
  })

  it.each([
    ["GET", "/admin/users/me?fields=*"],
    ["GET", "/admin/users/me/"],
    ["GET", "/ADMIN/users/me"],
    ["GET", "/admin//users/me"],
    ["GET", "/admin/users/%6de"],
    ["GET", "/admin/users/me/../../orders"],
    ["GET", "/admin/users"],
    ["GET", "/admin/modules?x=1"],
    ["GET", "/admin/modules/"],
    ["POST", "/admin/modules"],
    ["HEAD", "/admin/users/me"],
    ["POST", "/admin/users/me"],
    ["DELETE", "/admin/users/me"],
    ["POST", "/admin/feature-flags"],
    ["GET", "/admin/feature-flags/x"],
    ["GET", "/admin/invites/accept"],
    ["POST", "/admin/invites/accept/"],
    ["POST", "/admin/invites"],
    ["POST", "/admin/orders?/admin/invites/accept"],
    ["OPTIONS", "/admin/orders"],
  ])("keine Ausnahme: %s %s", async (method, url) => {
    expect(await admin({ ...OHNE_FAKTOR, method, url })).toMatchObject({ offen: false, status: 401 })
  })

  it("lässt Einladungen und öffentliche Schalter ohne Anmeldung zu", async () => {
    expect(await admin({ method: "POST", url: "/admin/invites/accept?token=x" })).toMatchObject({ offen: true })
    expect(await admin({ url: "/admin/feature-flags" })).toMatchObject({ offen: true })
  })
})

describe("Sperre vor /auth/mfa", () => {
  let nr = 0
  /** Eigenes Konto je Aufruf, die Grenze der Versuche zählt pro Konto. */
  const kontext = (extra = {}) => ({ ...VOLL, auth_identity_id: `authid_t${++nr}`, ...extra })
  const nurPasswort = () => kontext({ mfa_challenge_completed_at: null })

  it("lässt die erste Einrichtung mit dem Passwort allein zu", async () => {
    expect(await mfa({ kontext: nurPasswort(), faktor: null, method: "POST" })).toMatchObject({ offen: true })
  })

  it.each([
    ["GET", "/auth/mfa/factors"],
    ["POST", "/auth/mfa/recovery-codes"],
    ["POST", "/auth/mfa/factors/authmfa_1/verify"],
    ["DELETE", "/auth/mfa/factors/authmfa_1"],
  ])("sperrt bei aktivem Faktor ohne Prüfung: %s %s", async (method, url) => {
    expect(await mfa({ kontext: nurPasswort(), method, url })).toMatchObject({ offen: false, status: 401 })
  })

  it("merkt sich beim Abschalten, dass das Konto 2FA hatte, und sperrt danach das Passwort allein", async () => {
    const { offen, auth } = await mfa({ kontext: kontext(), method: "DELETE", url: "/auth/mfa/factors/authmfa_1" })
    expect(offen).toBe(true)
    expect(auth.updateAuthIdentities).toHaveBeenCalledWith(
      expect.objectContaining({ app_metadata: { user_id: "user_1", [MFA_WAR_AKTIV]: true } })
    )

    const konto = { ...KONTO, app_metadata: { user_id: "user_1", [MFA_WAR_AKTIV]: true } }
    expect(await mfa({ kontext: nurPasswort(), konto, faktor: null, method: "POST" })).toMatchObject({ offen: false, status: 403 })
    expect(await mfa({ kontext: kontext(), konto, faktor: null, method: "POST" })).toMatchObject({ offen: true })
  })

  it("begrenzt Code-Versuche pro Konto, auch über mehrere Anmeldungen", async () => {
    const einer = kontext({ actor_id: "" })
    const versuch = (k: object, i: number) =>
      mfa({ kontext: k as any, method: "POST", url: `/auth/mfa/challenges/c${i}/verify`, body: { code: "000000" } })
    for (let i = 0; i < 10; i++) {
      expect(await versuch(einer, i)).toMatchObject({ offen: true })
    }
    expect(await versuch(einer, 11)).toMatchObject({ offen: false, status: 429 })
    expect(await versuch(kontext({ actor_id: "" }), 1)).toMatchObject({ offen: true })
  })
})

describe("Einbau", () => {
  // Ohne `methods` hängt Medusa sie mit `app.use` ein: vor alle Routen, für jede Methode.
  it("hängt beide Sperren ohne Einschränkung auf Methoden ein", () => {
    const routen = (middlewares as any).routes
    const finde = (handler: unknown) => routen.find((r: any) => r.middlewares?.includes(handler))
    for (const [handler, matcher] of [
      [verlangeZweitenFaktor, "/admin"],
      [schuetzeMfaVerwaltung, "/auth/mfa"],
    ]) {
      const route = finde(handler)
      expect(route.matcher).toBe(matcher)
      expect(route.method ?? route.methods).toBeUndefined()
    }
  })
})
