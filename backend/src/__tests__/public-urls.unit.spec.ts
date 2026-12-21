import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"

import { LOOPBACK_HOSTS, publicUrl, publicUrlProblems } from "../lib/public-urls"

const BACKEND = join(__dirname, "..", "..")
const REPO = join(BACKEND, "..")

const OK = { STORE_URL: "https://jibbit.ch", MEDUSA_BACKEND_URL: "https://api.jibbit.ch" }

describe("publicUrl", () => {
  it("nimmt den gesetzten Wert, ohne abschliessenden Schrägstrich", () => {
    expect(publicUrl("STORE_URL", { STORE_URL: " https://jibbit.ch/ " })).toBe("https://jibbit.ch")
  })

  it("fällt ohne Wert auf die lokale Entwicklungsinstanz zurück", () => {
    expect(publicUrl("STORE_URL", {})).toBe("http://localhost:8000")
    expect(publicUrl("MEDUSA_BACKEND_URL", { MEDUSA_BACKEND_URL: "  " })).toBe("http://localhost:9000")
  })
})

describe("publicUrlProblems", () => {
  it("ist leer für öffentliche https-Adressen", () => {
    expect(publicUrlProblems(OK)).toEqual([])
  })

  it("meldet fehlende Werte", () => {
    expect(publicUrlProblems({ STORE_URL: OK.STORE_URL })).toEqual([
      "MEDUSA_BACKEND_URL ist nicht gesetzt.",
    ])
  })

  it.each([
    "http://localhost:8000",
    "http://127.0.0.1:8000",
    "http://0.0.0.0:8000",
    "http://[::1]:8000",
    "http://medusa:9000",
    "http://shop.localhost",
  ])("meldet %s als nicht von aussen erreichbar", (url) => {
    const [problem] = publicUrlProblems({ ...OK, STORE_URL: url })
    expect(problem).toMatch(/^STORE_URL zeigt auf .* nicht erreichbar\.$/)
  })

  it("meldet ungültige URLs und fremde Schemata", () => {
    expect(publicUrlProblems({ ...OK, STORE_URL: "jibbit.ch" })).toEqual([
      'STORE_URL ist keine gültige URL: "jibbit.ch".',
    ])
    expect(publicUrlProblems({ ...OK, STORE_URL: "ftp://jibbit.ch" })).toEqual([
      'STORE_URL muss http oder https sein: "ftp://jibbit.ch".',
    ])
  })

  it("kennt den Dienstnamen aus docker-compose.yml", () => {
    expect(LOOPBACK_HOSTS).toContain("medusa")
  })
})

/**
 * Regression: Mehrere Stellen hatten `process.env.X || "http://localhost:…"`
 * eigenhändig eingebaut. In Produktion lief das ohne Fehlermeldung nach
 * localhost. Die einzige lokale Vorgabe steht jetzt in lib/public-urls.ts.
 */
describe("keine eigenen localhost-Rückfälle", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) return name === "__tests__" ? [] : files(full)
      return /\.tsx?$/.test(name) ? [full] : []
    })

  it("im Backend-Code", () => {
    const sources = [...files(join(BACKEND, "src")), join(BACKEND, "medusa-config.ts")]
    const offenders = sources
      .filter((f) => !f.endsWith(join("lib", "public-urls.ts")))
      .filter((f) => /["'`]https?:\/\/(localhost|127\.0\.0\.1)/.test(readFileSync(f, "utf8")))
      .map((f) => relative(BACKEND, f))
    expect(offenders).toEqual([])
  })

  it("im docker-compose.yml für STORE_URL und MEDUSA_BACKEND_URL", () => {
    const compose = readFileSync(join(REPO, "docker-compose.yml"), "utf8")
    expect(compose).toMatch(/STORE_URL: \$\{STORE_URL:\?/)
    expect(compose).toMatch(/MEDUSA_BACKEND_URL: \$\{MEDUSA_BACKEND_URL:\?/)
  })
})
