/**
 * Jede Admin-Route, von Medusa und von uns, antwortet ohne Anmeldung mit 401.
 * Die Liste kommt aus den Dateien: Eine neue Route ist automatisch dabei.
 */
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

import { medusaIntegrationTestRunner } from "@medusajs/test-utils"

jest.setTimeout(60 * 1000)

// Beim Laden der Konfiguration nötig, darum hier und nicht über `env`.
for (const name of ["STORE_CORS", "ADMIN_CORS", "AUTH_CORS"]) {
  process.env[name] ??= "http://localhost:9000"
}

/** Von Medusa bewusst offen: welche Funktionen eingeschaltet sind, keine Daten. */
const OFFEN = ["GET /admin/feature-flags"]

const EIGENE = path.resolve(__dirname, "../../src/api")
const MEDUSA = path.join(path.dirname(require.resolve("@medusajs/medusa/package.json")), "dist/api")

const routen = (api: string) =>
  readdirSync(path.join(api, "admin"), { recursive: true, encoding: "utf8" })
    .filter((datei) => /(^|[\\/])route\.(ts|js)$/.test(datei))
    .flatMap((datei) => {
      const code = readFileSync(path.join(api, "admin", datei), "utf8")
      const url = path.posix
        .join("/admin", path.dirname(datei).replace(/\\/g, "/"))
        .replace(/\[[^\]]+\]/g, "x")
      const methoden = ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((m) =>
        new RegExp(`export (const|async function|function) ${m}\\b|exports\\.${m} = (?!void)`).test(code)
      )
      expect([datei, methoden]).not.toEqual([datei, []])
      return methoden.map((m) => `${m} ${url}`)
    })

medusaIntegrationTestRunner({
  testSuite: ({ api }) => {
    /** Alle Routen, die mit diesen Headern etwas anderes als 401 antworten. */
    const nichtGesperrt = async (liste: string[], headers: Record<string, string>) => {
      const offen: string[] = []
      const rest = [...liste]
      await Promise.all(
        Array.from({ length: 10 }, async () => {
          for (let route = rest.pop(); route; route = rest.pop()) {
            const [method, url] = route.split(" ")
            const { status } = await api.request({
              method,
              url,
              headers,
              data: method === "GET" ? undefined : {},
              validateStatus: () => true,
            })
            if (status !== 401) offen.push(route)
          }
        })
      )
      return offen.sort()
    }

    describe("Admin-Routen ohne Anmeldung", () => {
      it("findet unsere und Medusas Routen", () => {
        expect(routen(EIGENE)).toContain("GET /admin/buchhaltung/umsatz")
        expect(routen(MEDUSA)).toEqual(expect.arrayContaining(["GET /admin/orders", "DELETE /admin/products/x"]))
        expect(routen(MEDUSA).length).toBeGreaterThan(300)
      })

      it("antworten alle mit 401: ohne Token, mit erfundenem und mit dem Token einer Kundin", async () => {
        const kundin = { email: "kundin@example.test", password: "Test-Passwort-1" }
        const { token } = (await api.post("/auth/customer/emailpass/register", kundin)).data
        const alle = [...routen(EIGENE), ...routen(MEDUSA)]
        for (const headers of [
          {},
          { Authorization: "Bearer erfunden" },
          { Authorization: `Basic ${Buffer.from("sk_erfunden:").toString("base64")}` },
          { Authorization: `Bearer ${token}` },
        ] as Record<string, string>[]) {
          expect(await nichtGesperrt(alle, headers)).toEqual(OFFEN)
        }
      })
    })
  },
})
