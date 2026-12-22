/**
 * Medusa hat keine Einstellung für das Favicon des Admins; der Bundler schreibt fest einen
 * Platzhalter ins HTML (@medusajs/admin-bundler, writeHTMLFile). Er wird hier als Teil von `npm run
 * build` ersetzt.
 * Fehlt der Platzhalter, bricht das Skript ab: Sonst verschwände das Favicon bei einem
 * Medusa-Upgrade unbemerkt.
 */

import { copyFile, readFile, readdir, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HIER = dirname(fileURLToPath(import.meta.url))
const WURZEL = resolve(HIER, "..")
const ICON = join(WURZEL, "assets", "admin-favicon.png")

const PLATZHALTER = /<link rel="icon" href="data:," data-placeholder-favicon\s*\/?>/

async function findeAdminHtml(start) {
  const stapel = [start]
  while (stapel.length) {
    const dir = stapel.pop()
    let eintraege
    try {
      eintraege = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of eintraege) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        // Gross und ohne Belang.
        if (e.name !== "node_modules") stapel.push(p)
      } else if (e.name === "index.html" && p.includes("admin")) {
        return p
      }
    }
  }
  return null
}

const medusaDir = join(WURZEL, ".medusa")
if (!existsSync(medusaDir)) {
  console.error("[admin-favicon] .medusa fehlt — lief `medusa build` vorher?")
  process.exit(1)
}

const html = await findeAdminHtml(medusaDir)
if (!html) {
  console.error("[admin-favicon] Keine gebaute Admin-index.html unter .medusa gefunden.")
  process.exit(1)
}

const inhalt = await readFile(html, "utf8")
if (!PLATZHALTER.test(inhalt)) {
  if (inhalt.includes("admin-favicon.png")) {
    console.log("[admin-favicon] Bereits gesetzt — nichts zu tun.")
    process.exit(0)
  }
  console.error(
    "[admin-favicon] Der Platzhalter von Medusa steht nicht mehr in " +
      html +
      ". Wahrscheinlich hat ein Medusa-Upgrade die Vorlage geaendert. " +
      "Bitte writeHTMLFile in @medusajs/admin-bundler nachsehen und dieses " +
      "Skript anpassen — sonst faellt das Favicon still weg."
  )
  process.exit(1)
}

await copyFile(ICON, join(dirname(html), "admin-favicon.png"))
await writeFile(
  html,
  inhalt.replace(PLATZHALTER, '<link rel="icon" type="image/png" href="./admin-favicon.png" />'),
  "utf8"
)
console.log("[admin-favicon] Favicon gesetzt in " + html)
