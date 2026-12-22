/**
 * Die Pflicht-2FA gegen ein echtes Medusa mit Postgres: src/lib/admin-mfa.ts,
 * docs/admin-2fa.md. Codes rechnet dieselbe Funktion aus wie der Server.
 */
import http from "node:http"

import {
  createApiKeysWorkflow,
  createUserAccountWorkflow,
  generateResetPasswordTokenWorkflow,
} from "@medusajs/medusa/core-flows"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"

import zuruecksetzen from "../../src/scripts/admin-2fa-zuruecksetzen"

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { generateTotpCode } = require("@medusajs/auth/dist/utils/totp")

jest.setTimeout(60 * 1000)

// Beim Laden der Konfiguration nötig, darum hier und nicht über `env`.
for (const name of ["STORE_CORS", "ADMIN_CORS", "AUTH_CORS"]) {
  process.env[name] ??= "http://localhost:9000"
}

const PASSWORT = "Test-Passwort-1"

const SCHRITT_MS = 30_000
const letzterSchritt = new Map<string, number>()

/**
 * Medusa nimmt jeden Code nur einmal an, darum bei jedem Aufruf der nächste
 * freie. Einen Schritt voraus ist erlaubt, also höchstens zwei je Faktor.
 */
const richtigerCode = (secret: string): string => {
  const jetzt = Math.floor(Date.now() / SCHRITT_MS)
  const schritt = Math.max(jetzt, (letzterSchritt.get(secret) ?? 0) + 1)
  if (schritt > jetzt + 1) throw new Error("Für diesen Faktor gibt es gerade keinen freien Code mehr.")
  letzterSchritt.set(secret, schritt)
  return generateTotpCode({ secret, timestamp: schritt * SCHRITT_MS })
}

/** Sicher falsch: keiner der Codes, die rund um jetzt gelten. */
const falscherCode = (secret: string): string => {
  const gueltig = [-3, -2, -1, 0, 1, 2, 3].map((n) =>
    generateTotpCode({ secret, timestamp: Date.now() + n * SCHRITT_MS })
  )
  return ["111111", "222222", "333333", "444444", "555555", "666666", "777777", "888888"].find(
    (code) => !gueltig.includes(code)
  )!
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let lfd = 0

    type Zugang = { token?: string; cookie?: string }

    const ruf = async (method: string, url: string, zugang: Zugang = {}, data?: unknown) =>
      api.request({
        method,
        url,
        data,
        validateStatus: () => true,
        headers: {
          ...(zugang.token ? { Authorization: `Bearer ${zugang.token}` } : {}),
          ...(zugang.cookie ? { Cookie: zugang.cookie } : {}),
        },
      })

    const passwort = (email: string, password = PASSWORT, actor = "user") =>
      ruf("POST", `/auth/${actor}/emailpass`, {}, { email, password })

    const sitzung = async (token: string): Promise<Zugang> => {
      const res = await ruf("POST", "/auth/session", { token })
      expect(res.status).toBe(200)
      return { cookie: res.headers["set-cookie"][0].split(";")[0] }
    }

    const neuerAdmin = async () => {
      const email = `admin-${++lfd}@example.test`
      const reg = await ruf("POST", "/auth/user/emailpass/register", {}, { email, password: PASSWORT })
      const { auth_identity_id } = JSON.parse(
        Buffer.from(reg.data.token.split(".")[1], "base64url").toString()
      )
      const { result: user } = await createUserAccountWorkflow(getContainer()).run({
        input: { authIdentityId: auth_identity_id, userData: { email } },
      })
      return { email, auth_identity_id, user_id: user.id }
    }

    /** Anmelden mit Passwort, ohne dass es schon einen Faktor gibt. */
    const ersteAnmeldung = async (email: string) => {
      const res = await passwort(email)
      expect(res.data.mfa_required).toBeUndefined()
      return sitzung(res.data.token)
    }

    const einrichten = async (zugang: Zugang) => {
      const start = await ruf("POST", "/auth/mfa/factors", zugang, { provider: "totp", label: "App" })
      expect(start.status).toBe(200)
      const { secret, otpauth_url, mfa_factor } = start.data
      const url = `/auth/mfa/factors/${mfa_factor.id}/verify`
      return { secret: secret as string, otpauth_url, id: mfa_factor.id as string, url }
    }

    const adminMitFaktor = async () => {
      const admin = await neuerAdmin()
      const zugang = await ersteAnmeldung(admin.email)
      const faktor = await einrichten(zugang)
      const ok = await ruf("POST", faktor.url, zugang, { code: richtigerCode(faktor.secret) })
      expect(ok.status).toBe(200)
      expect(ok.data.recovery_codes).toHaveLength(10)
      return { ...admin, zugang, ...faktor, recovery_codes: ok.data.recovery_codes as string[] }
    }

    /** Zweiter Schritt der Anmeldung. */
    const pruefe = (anmeldung: any, code: string, method = "totp") =>
      ruf(
        "POST",
        `/auth/mfa/challenges/${anmeldung.data.mfa_challenge.id}/verify`,
        { token: anmeldung.data.token },
        { method, code }
      )

    const mitZweitemFaktor = async (email: string, code: string, method = "totp", password = PASSWORT) => {
      const res = await pruefe(await passwort(email, password), code, method)
      expect(res.status).toBe(200)
      return res.data.token as string
    }

    const status = async (zugang: Zugang, method = "GET", url = "/admin/products") =>
      (await ruf(method, url, zugang, method === "GET" ? undefined : {})).status

    /** Ohne axios: das räumt Pfade wie `//admin` oder `/../` vor dem Senden auf. */
    const rohStatus = (path: string, zugang: Zugang) =>
      new Promise<number>((resolve, reject) => {
        const { hostname, port } = new URL(api.defaults.baseURL)
        const headers = zugang.token
          ? { Authorization: `Bearer ${zugang.token}` }
          : { Cookie: zugang.cookie }
        http
          .get({ hostname, port, path, headers }, (res) => {
            res.resume()
            resolve(res.statusCode!)
          })
          .on("error", reject)
      })

    describe("Pflicht-2FA im Admin", () => {
      it("sperrt ein Konto ohne Faktor, per Sitzung und per Token, in jeder Schreibweise", async () => {
        const { email } = await neuerAdmin()
        const { token } = (await passwort(email)).data
        const cookie = await sitzung(token)

        for (const zugang of [{ token }, cookie]) {
          expect(await status(zugang)).toBe(401)
          expect(await status(zugang, "GET", "/admin/users/me")).toBe(200)
          expect(await ruf("GET", "/admin/modules", zugang)).toMatchObject({
            status: 200,
            data: { modules: expect.arrayContaining([{ key: "user" }]) },
          })
          expect(await status(zugang, "GET", "/admin/modules/")).toBe(401)
          expect(await status(zugang, "GET", "/admin/users/me?fields=*")).toBe(401)
          expect(await status(zugang, "GET", "/admin/users/me/")).toBe(401)
          expect(await status(zugang, "POST", "/admin/users/me")).toBe(401)
          expect(await status(zugang, "GET", "/admin/users")).toBe(401)
          expect(await status(zugang, "POST", "/admin/invites")).toBe(401)
          expect(await status(zugang, "POST", "/admin/api-keys")).toBe(401)
          for (const method of ["HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
            expect(await status(zugang, method)).toBe(401)
          }
          for (const url of [
            "/ADMIN/products",
            "/Admin/Products",
            "/admin/products/",
            "/admin//products",
            "/admin/%70roducts",
            "/admin/users/me/../../products",
            "/admin/dashboard/verkauf",
            "/admin/feature-flags/../products",
          ]) {
            expect([url, await rohStatus(url, zugang)]).toEqual([url, 401])
          }
          // Diese Schreibweisen kennt der Router nicht; durch kommt nie etwas.
          for (const url of ["//admin/products", "/%61dmin/products", "/admin%2Fproducts"]) {
            expect([url, await rohStatus(url, zugang)]).toEqual([url, 404])
          }
        }
      })

      it("lässt einrichten, danach offen; eine neue Anmeldung nur mit Passwort bleibt gesperrt", async () => {
        const { email } = await neuerAdmin()
        const { token: altesToken } = (await passwort(email)).data
        const zugang = await sitzung(altesToken)
        const andereSitzung = await sitzung(altesToken)

        const faktor = await einrichten(zugang)
        expect(decodeURIComponent(faktor.otpauth_url)).toContain("jibbit.ch Admin")
        expect((await ruf("POST", faktor.url, zugang, { code: falscherCode(faktor.secret) })).status).not.toBe(200)
        expect(await status(zugang)).toBe(401)

        expect((await ruf("POST", faktor.url, zugang, { code: richtigerCode(faktor.secret) })).status).toBe(200)
        expect(await status(zugang)).toBe(200)

        // Was vor dem Einrichten nur mit Passwort entstand, nützt nichts mehr.
        for (const alt of [andereSitzung, { token: altesToken }]) {
          expect(await status(alt)).toBe(401)
          expect(await status(alt, "GET", "/admin/users/me")).toBe(401)
          expect(await status(alt, "GET", "/admin/modules")).toBe(401)
          expect(await status(alt, "GET", "/auth/mfa/factors")).toBe(401)
          expect(await status(alt, "POST", "/auth/mfa/recovery-codes")).toBe(401)
          expect(await status(alt, "DELETE", `/auth/mfa/factors/${faktor.id}`)).toBe(401)
          const refresh = await ruf("POST", "/auth/token/refresh", alt)
          expect(await status({ token: refresh.data.token })).toBe(401)
        }

        const neu = await passwort(email)
        expect(neu.data.mfa_required).toBe(true)
        expect(await status({ token: neu.data.token })).toBe(401)
        const halb = await sitzung(neu.data.token)
        expect(await status(halb)).toBe(401)
        expect(await status(halb, "GET", "/admin/users/me")).toBe(401)
        expect(await status(halb, "POST", "/auth/mfa/recovery-codes")).toBe(401)
        const refresh = await ruf("POST", "/auth/token/refresh", { token: neu.data.token })
        expect(refresh.status === 200 ? await status({ token: refresh.data.token }) : 401).toBe(401)
      })

      it("prüft Codes beim Anmelden: falsch, zu oft falsch, richtig", async () => {
        const { email, secret, zugang } = await adminMitFaktor()
        const code = richtigerCode(secret)

        const anmeldung = await passwort(email)
        for (let i = 0; i < 5; i++) {
          expect((await pruefe(anmeldung, falscherCode(secret))).status).toBe(400)
        }
        // Nach fünf Fehlern hilft auch der richtige Code nicht mehr.
        expect((await pruefe(anmeldung, code)).status).toBe(400)

        const token = await mitZweitemFaktor(email, code)
        expect(await status({ token })).toBe(200)
        expect(await status(await sitzung(token))).toBe(200)
        // Die Anmeldung auf einem zweiten Gerät beendet die erste nicht.
        expect(await status(zugang)).toBe(200)

        // Über neue Anmeldungen weiterraten geht nur bis zur Grenze pro Konto.
        const weitere = await passwort(email)
        const antworten: number[] = []
        for (let i = 0; i < 4; i++) {
          antworten.push((await pruefe(weitere, falscherCode(secret))).status)
        }
        expect(antworten).toEqual([400, 400, 429, 429])
        expect((await pruefe(await passwort(email), code)).status).toBe(429)
      })

      it("nimmt einen Code aus der App genau einmal an", async () => {
        const { email, secret } = await adminMitFaktor()
        const code = richtigerCode(secret)
        await mitZweitemFaktor(email, code)
        expect((await pruefe(await passwort(email), code)).status).toBe(400)
      })

      it("nimmt einen Notfall-Code genau einmal an, neue gibt es nur mit Code aus der App", async () => {
        const { email, zugang, secret, recovery_codes: alte } = await adminMitFaktor()
        const erste = await pruefe(await passwort(email), alte[0], "recovery_code")
        expect(await status({ token: erste.data.token })).toBe(200)
        const zweite = await pruefe(await passwort(email), alte[0], "recovery_code")
        expect(zweite.status).toBe(400)

        const neueCodes = (data: unknown) => ruf("POST", "/auth/mfa/recovery-codes", zugang, data)
        expect((await neueCodes({})).status).toBe(400)
        expect((await neueCodes({ method: "totp", code: falscherCode(secret) })).status).toBe(400)
        const { recovery_codes: neue } = (await neueCodes({ method: "totp", code: richtigerCode(secret) })).data
        expect(neue).toHaveLength(10)
        expect(await status(zugang)).toBe(200)

        expect((await pruefe(await passwort(email), alte[1], "recovery_code")).status).toBe(400)
        await mitZweitemFaktor(email, neue[0], "recovery_code")
      })

      it("schaltet nur mit Code ab, und ein Passwort allein richtet danach nichts Neues ein", async () => {
        const { email, zugang, id, secret } = await adminMitFaktor()
        expect((await ruf("DELETE", `/auth/mfa/factors/${id}`, zugang, {})).status).toBe(400)
        const weg = await ruf("DELETE", `/auth/mfa/factors/${id}`, zugang, {
          method: "totp",
          code: richtigerCode(secret),
        })
        expect(weg.data.mfa_factor.status).toBe("disabled")
        expect(await status(zugang)).toBe(401)

        const nurPasswort = await ersteAnmeldung(email)
        expect(await status(nurPasswort)).toBe(401)
        const versuch = await ruf("POST", "/auth/mfa/factors", nurPasswort, { provider: "totp" })
        expect(versuch.status).toBe(403)

        // Die Sitzung, die den Faktor bestanden hatte, darf den Nachfolger setzen.
        const neu = await einrichten(zugang)
        await ruf("POST", neu.url, zugang, { code: richtigerCode(neu.secret) })
        expect(await status(zugang)).toBe(200)
        expect(await status(nurPasswort)).toBe(401)
      })

      it("beendet alte Sitzungen und Token beim Passwortwechsel und beim Löschen des Admins", async () => {
        const { email, secret, zugang, auth_identity_id, recovery_codes } = await adminMitFaktor()
        const token = await mitZweitemFaktor(email, richtigerCode(secret))
        expect(await status({ token })).toBe(200)

        const { result: resetToken } = await generateResetPasswordTokenWorkflow(getContainer()).run({
          input: {
            entityId: email,
            actorType: "user",
            provider: "emailpass",
            secret: getContainer().resolve(ContainerRegistrationKeys.CONFIG_MODULE).projectConfig
              .http.jwtSecret as string,
          },
        })
        const neuesPasswort = "Neues-Passwort-2"
        const wechsel = await ruf("POST", "/auth/user/emailpass/update", { token: resetToken as string }, { password: neuesPasswort })
        expect(wechsel.status).toBe(200)
        expect(await status({ token })).toBe(401)
        expect(await status(zugang)).toBe(401)
        const refresh = await ruf("POST", "/auth/token/refresh", { token })
        expect(await status({ token: refresh.data.token })).toBe(401)

        const neu = await mitZweitemFaktor(email, recovery_codes[0], "recovery_code", neuesPasswort)
        expect(await status({ token: neu })).toBe(200)

        await getContainer().resolve(Modules.AUTH).updateAuthIdentities({
          id: auth_identity_id,
          app_metadata: { user_id: null },
        })
        expect(await status({ token: neu })).toBe(401)
      })

      it("ändert die eigene Login-Adresse nur mit Passwort und beendet danach alle Sitzungen", async () => {
        const { email, secret, zugang, user_id } = await adminMitFaktor()
        const token = await mitZweitemFaktor(email, richtigerCode(secret))
        const anderer = await neuerAdmin()
        const kundin = `kundin-${email}`
        await ruf("POST", "/auth/customer/emailpass/register", {}, { email: kundin, password: PASSWORT })

        const aendere = (data: object, z: Zugang = zugang) => ruf("POST", "/admin/users/me/email", z, data)
        const adresse = async () =>
          (await getContainer().resolve(Modules.USER).retrieveUser(user_id)).email
        const neu = `neu-${email}`

        for (const [data, meldung] of [
          [{ email: neu, password: "falsch" }, "Passwort"],
          [{ email: "keine-adresse", password: PASSWORT }, "@"],
          [{ email, password: PASSWORT }, "bereits deine"],
          [{ email: anderer.email.toUpperCase(), password: PASSWORT }, "anderen Admin"],
          [{ email: kundin, password: PASSWORT }, "Kundenkonto"],
        ] as const) {
          const res = await aendere(data)
          expect(res.status).toBe(400)
          expect(res.data.message).toContain(meldung)
        }
        expect((await aendere({ email: neu })).status).toBe(400)
        expect((await aendere({ email: neu, password: PASSWORT }, {})).status).toBe(401)
        // Nichts davon hat etwas geändert oder die Sitzungen beendet.
        expect(await adresse()).toBe(email)
        expect(await status(zugang)).toBe(200)

        const ok = await aendere({ email: ` ${neu.toUpperCase()} `, password: PASSWORT })
        expect(ok).toMatchObject({ status: 200, data: { email: neu } })
        expect(await adresse()).toBe(neu)
        expect(await status(zugang)).toBe(401)
        expect(await status({ token })).toBe(401)

        expect((await passwort(email)).status).toBe(401)
        // Die Anmeldung mit der neuen Adresse verlangt weiterhin den zweiten Faktor.
        expect((await passwort(neu)).data).toMatchObject({ mfa_required: true })
      })

      it("bremst das Raten des Passworts beim Ändern der Login-Adresse", async () => {
        const { email, zugang } = await adminMitFaktor()
        const rate = () =>
          ruf("POST", "/admin/users/me/email", zugang, { email: `neu-${email}`, password: "falsch" })
        for (let i = 0; i < 10; i++) expect((await rate()).status).toBe(400)
        expect((await rate()).status).toBe(429)
      })

      it("Notausgang: das Skript entfernt den Faktor, alte Sitzungen bleiben zu", async () => {
        const { email, zugang, recovery_codes } = await adminMitFaktor()

        await zuruecksetzen({ container: getContainer(), args: [`email=${email}`] })
        expect(await status(zugang)).toBe(200)

        await zuruecksetzen({ container: getContainer(), args: ["schreiben", `email=${email}`] })
        expect(await status(zugang)).toBe(401)

        const neueSitzung = await ersteAnmeldung(email)
        const neu = await einrichten(neueSitzung)
        await ruf("POST", neu.url, neueSitzung, { code: richtigerCode(neu.secret) })
        expect(await status(neueSitzung)).toBe(200)
        expect(await status(zugang)).toBe(401)
        const alterCode = await pruefe(await passwort(email), recovery_codes[0], "recovery_code")
        expect(alterCode.status).toBe(400)
      })

      it("lässt Einladungen annehmen und öffentliche Schalter lesen, sonst nichts ohne Anmeldung", async () => {
        const email = `gast-${++lfd}@example.test`
        const einladung = await getContainer().resolve(Modules.USER).createInvites({ email })
        const reg = await ruf("POST", "/auth/user/emailpass/register", {}, { email, password: PASSWORT })
        const annahme = await ruf(
          "POST",
          `/admin/invites/accept?token=${einladung.token}`,
          { token: reg.data.token },
          { email, first_name: "Gast", last_name: "Test" }
        )
        expect(annahme.status).toBe(200)
        expect(await status(await ersteAnmeldung(email))).toBe(401)

        expect(await status({}, "GET", "/admin/feature-flags")).toBe(200)
        expect(await status({})).toBe(401)
        expect(await status({}, "GET", "/admin/users/me")).toBe(401)
      })

      it("lässt Kunden unberührt und geheime API-Schlüssel gelten", async () => {
        const email = `kunde-${++lfd}@example.test`
        const { user_id } = await neuerAdmin()
        const { result: keys } = await createApiKeysWorkflow(getContainer()).run({
          input: {
            api_keys: [
              { title: "Shop", type: "publishable", created_by: user_id },
              { title: "Geheim", type: "secret", created_by: user_id },
            ],
          },
        })
        const [shop, geheim] = ["publishable", "secret"].map((t) => keys.find((k) => k.type === t)!)

        const store = (method: string, url: string, token: string, data?: unknown) =>
          api.request({
            method,
            url,
            data,
            validateStatus: () => true,
            headers: { Authorization: `Bearer ${token}`, "x-publishable-api-key": shop.token },
          })

        const reg = await ruf("POST", "/auth/customer/emailpass/register", {}, { email, password: PASSWORT })
        expect((await store("POST", "/store/customers", reg.data.token, { email })).status).toBe(200)
        const login = await passwort(email, PASSWORT, "customer")
        expect(login.data.mfa_required).toBeUndefined()
        const { token } = login.data
        expect((await store("GET", "/store/customers/me", token)).data.customer.email).toBe(email)
        const refresh = await ruf("POST", "/auth/token/refresh", { token })
        expect((await store("GET", "/store/customers/me", refresh.data.token)).status).toBe(200)

        // Für den Kunden gibt es weder Admin noch 2FA-Verwaltung.
        for (const zugang of [{ token }, await sitzung(token)]) {
          expect(await status(zugang)).toBe(401)
          expect(await status(zugang, "GET", "/auth/mfa/factors")).toBe(401)
          expect(await status(zugang, "POST", "/auth/mfa/factors")).toBe(401)
        }

        const basic = (schluessel: string) =>
          api.get("/admin/products", { auth: { username: schluessel, password: "" }, validateStatus: () => true })
        expect((await basic(geheim.token)).status).toBe(200)
        expect((await basic("sk_falsch")).status).toBe(401)
        expect(await status({ token: geheim.token })).toBe(401)
      })
    })
  },
})
