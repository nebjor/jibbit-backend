/**
 * Eigenes Passwort im Admin ändern, gegen ein echtes Medusa mit Postgres:
 * src/api/admin/passwort/route.ts, src/lib/admin-mfa.ts.
 */
import { createApiKeysWorkflow, createUserAccountWorkflow } from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { generateTotpCode } = require("@medusajs/auth/dist/utils/totp")

jest.setTimeout(60 * 1000)

// Beim Laden der Konfiguration nötig, darum hier und nicht über `env`.
for (const name of ["STORE_CORS", "ADMIN_CORS", "AUTH_CORS"]) {
  process.env[name] ??= "http://localhost:9000"
}

const ALT = "Test-Passwort-1"
const NEU = "Neues-Passwort-2"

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

    const anmelden = (email: string, password: string) =>
      ruf("POST", "/auth/user/emailpass", {}, { email, password })

    const cookieAus = (res: any): Zugang => ({ cookie: res.headers["set-cookie"][0].split(";")[0] })

    const sitzung = async (token: string) => cookieAus(await ruf("POST", "/auth/session", { token }))

    const status = async (zugang: Zugang) => (await ruf("GET", "/admin/products", zugang)).status

    const wechsel = (zugang: Zugang, aktuelles_passwort = ALT, neues_passwort = NEU, mehr = {}) =>
      ruf("POST", "/admin/passwort", zugang, { aktuelles_passwort, neues_passwort, ...mehr })

    const neuerAdmin = async () => {
      const email = `admin-${++lfd}@example.test`
      const reg = await ruf("POST", "/auth/user/emailpass/register", {}, { email, password: ALT })
      const { auth_identity_id } = JSON.parse(
        Buffer.from(reg.data.token.split(".")[1], "base64url").toString()
      )
      const { result } = await createUserAccountWorkflow(getContainer()).run({
        input: { authIdentityId: auth_identity_id, userData: { email } },
      })
      const { token } = (await anmelden(email, ALT)).data
      return { email, user_id: result.id, token: token as string, zugang: await sitzung(token) }
    }

    /**
     * Läuft auch mit Medusa 2.25: das nimmt jeden Code nur einmal an, darum
     * `naechsterCode`, und gibt die Wiederherstellungscodes schon hier aus.
     */
    const adminMitFaktor = async () => {
      const admin = await neuerAdmin()
      const start = await ruf("POST", "/auth/mfa/factors", admin.zugang, { provider: "totp" })
      const { secret, mfa_factor } = start.data
      const jetzt = Date.now()
      const ok = await ruf("POST", `/auth/mfa/factors/${mfa_factor.id}/verify`, admin.zugang, {
        code: generateTotpCode({ secret, timestamp: jetzt }),
      })
      expect(ok.status).toBe(200)
      expect(await status(admin.zugang)).toBe(200)
      return {
        ...admin,
        faktorId: mfa_factor.id as string,
        recovery_codes: ok.data.recovery_codes as string[] | undefined,
        naechsterCode: generateTotpCode({ secret, timestamp: jetzt + 30_000 }) as string,
      }
    }

    const mitCode = async (email: string, password: string, code: string, method = "totp") => {
      const { data } = await anmelden(email, password)
      expect(data.mfa_required).toBe(true)
      const url = `/auth/mfa/challenges/${data.mfa_challenge.id}/verify`
      const res = await ruf("POST", url, { token: data.token }, { method, code })
      expect(res.status).toBe(200)
      return res.data.token as string
    }

    describe("Passwort im Admin ändern", () => {
      it("gilt sofort: das alte Passwort ist weg, 2FA und Wiederherstellungscodes bleiben", async () => {
        const { email, zugang, faktorId, naechsterCode, ...admin } = await adminMitFaktor()
        const [notfallCode] =
          admin.recovery_codes ?? (await ruf("POST", "/auth/mfa/recovery-codes", zugang, {})).data.recovery_codes

        const res = await wechsel(zugang)
        expect([res.status, res.data]).toEqual([200, { success: true }])

        expect((await anmelden(email, ALT)).status).toBe(401)
        const nurPasswort = await anmelden(email, NEU)
        expect(nurPasswort.data.mfa_required).toBe(true)
        expect(await status({ token: nurPasswort.data.token })).toBe(401)

        const faktoren = await ruf("GET", "/auth/mfa/factors", cookieAus(res))
        expect(faktoren.data.mfa_factors).toMatchObject([{ id: faktorId, status: "enabled" }])
        expect(await status({ token: await mitCode(email, NEU, naechsterCode) })).toBe(200)
        const notfall = await mitCode(email, NEU, notfallCode, "recovery_code")
        expect(await status({ token: notfall })).toBe(200)
      })

      it("beendet alle anderen Sitzungen und Token, die eigene geht mit neuem Cookie weiter", async () => {
        const { email, zugang, naechsterCode } = await adminMitFaktor()
        const token = await mitCode(email, ALT, naechsterCode)
        const anderesGeraet = await sitzung(token)
        expect(await status({ token })).toBe(200)
        expect(await status(anderesGeraet)).toBe(200)

        // Medusa vergleicht auf die Sekunde: ohne Pause fiele eine alte Sitzung nicht auf.
        await new Promise((weiter) => setTimeout(weiter, 1100))
        const eigene = cookieAus(await wechsel(zugang))
        expect(eigene.cookie).not.toBe(zugang.cookie)
        expect(await status(eigene)).toBe(200)
        for (const alt of [zugang, anderesGeraet, { token }]) {
          expect(await status(alt)).toBe(401)
          const refresh = await ruf("POST", "/auth/token/refresh", alt)
          expect(refresh.status === 200 ? await status({ token: refresh.data.token }) : 401).toBe(401)
        }

        expect((await wechsel(eigene, NEU, ALT)).status).toBe(200)
        expect((await anmelden(email, ALT)).status).toBe(200)
      })

      it("geht auch mit Token, der danach nicht mehr gilt", async () => {
        const { email, naechsterCode } = await adminMitFaktor()
        const token = await mitCode(email, ALT, naechsterCode)
        expect((await wechsel({ token })).status).toBe(200)
        expect(await status({ token })).toBe(401)
        expect((await anmelden(email, NEU)).status).toBe(200)
      })

      it("ändert nichts bei falschem aktuellem Passwort oder ungültigen Angaben", async () => {
        const { email, zugang } = await adminMitFaktor()
        const andere = await neuerAdmin()

        const falsch = await wechsel(zugang, "falsch")
        expect(falsch.status).toBe(400)
        expect(falsch.data.message).toBe("Das aktuelle Passwort stimmt nicht.")
        // Das Passwort einer anderen Person hilft nicht, und wählen lässt sie sich nicht.
        expect((await wechsel(zugang, "")).status).toBe(400)
        expect((await wechsel(zugang, ALT, "kurz")).status).toBe(400)
        expect((await wechsel(zugang, ALT, ALT)).status).toBe(400)
        expect((await ruf("POST", "/admin/passwort", zugang, { neues_passwort: NEU })).status).toBe(400)
        for (const mehr of [{ email: andere.email }, { user_id: andere.user_id }]) {
          expect((await wechsel(zugang, ALT, NEU, mehr)).status).toBe(400)
        }

        expect(await status(zugang)).toBe(200)
        for (const adresse of [email, andere.email]) {
          expect((await anmelden(adresse, ALT)).status).toBe(200)
          expect((await anmelden(adresse, NEU)).status).toBe(401)
        }
      })

      it("bleibt zu ohne Anmeldung, ohne zweiten Faktor und für API-Schlüssel", async () => {
        const ohneFaktor = await neuerAdmin()
        const mitFaktor = await adminMitFaktor()
        const nurPasswort = (await anmelden(mitFaktor.email, ALT)).data.token

        for (const zugang of [
          {},
          { token: ohneFaktor.token },
          ohneFaktor.zugang,
          { token: nurPasswort },
          await sitzung(nurPasswort),
        ]) {
          expect((await wechsel(zugang)).status).toBe(401)
        }

        const { result } = await createApiKeysWorkflow(getContainer()).run({
          input: { api_keys: [{ title: "Geheim", type: "secret", created_by: mitFaktor.user_id }] },
        })
        const schluessel = await api.post(
          "/admin/passwort",
          { aktuelles_passwort: ALT, neues_passwort: NEU },
          { auth: { username: result[0].token, password: "" }, validateStatus: () => true }
        )
        expect(schluessel.status).toBe(403)

        for (const { email } of [ohneFaktor, mitFaktor]) {
          expect((await anmelden(email, ALT)).status).toBe(200)
        }
      })

      it("macht nach zehn Versuchen Pause, auch für das richtige Passwort", async () => {
        const { email, zugang } = await adminMitFaktor()
        for (let i = 0; i < 10; i++) {
          expect((await wechsel(zugang, `falsch-${i}`)).status).toBe(400)
        }
        const res = await wechsel(zugang)
        expect(res.status).toBe(429)
        expect(Number(res.headers["retry-after"])).toBeGreaterThan(0)
        expect((await anmelden(email, ALT)).status).toBe(200)
      })
    })
  },
})
