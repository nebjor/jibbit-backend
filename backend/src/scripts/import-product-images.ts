/**
 * Lädt Produktbilder hoch und ordnet sie zu. Ablauf und Optionen: docs/produktbilder.md
 *   npx medusa exec ./src/scripts/import-product-images.js schreiben /app/media/product-images.json
 * Ohne `schreiben` ein Probelauf, siehe script-args.ts. `dir=<pfad>` zeigt auf die aufbereiteten
 * Dateien, Vorgabe <ordner der json>/produktbilder.
 * In `images` und `thumbnail` steht die WebP-Fassung. Die JPEG/PNG-Fassung steht nur in
 * `metadata.image_sources`, für Abnehmer ohne WebP.
 * `metadata.image_sources` (Quelldateiname → URLs) macht den Lauf wiederholbar. Die URL allein
 * taugt dazu nicht: Der local-Provider stellt jedem Schlüssel `Date.now()` voran.
 */

import { readFileSync, existsSync } from "node:fs"
import { basename, dirname, extname, join, resolve } from "node:path"

import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  updateProductsWorkflow,
  uploadFilesWorkflow,
} from "@medusajs/medusa/core-flows"

import { applyHint, parseScriptArgs, resolveRunMode } from "./script-args"
import { LOOPBACK_HOSTS, publicUrl } from "../lib/public-urls"

/** In der Reihenfolge der Suche. */
const FALLBACK_EXTENSIONS = [".jpg", ".png"]

const MIME_TYPES: Record<string, string> = {
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
}

type ImageMapping = {
  produkte: { product: string; bilder: string[] }[]
  nicht_zugeordnet?: { datei: string; grund: string }[]
  ohne_bild?: string[]
}

/** Inhalt von product.metadata.image_sources. */
type UploadedSource = { image: string; fallback?: string }
type ImageSources = Record<string, UploadedSource>

type ProductRow = {
  id: string
  title: string
  thumbnail: string | null
  metadata: Record<string, unknown> | null
  images: { url: string }[] | null
}

/**
 * Medusa schreibt beim Upload eine absolute URL in die Datenbank, gebildet aus MEDUSA_BACKEND_URL.
 * Ist der Wert falsch, sind alle Bilder tot und müssen neu hochgeladen werden. Ohne den Wert gälte
 * still localhost:9000.
 */
function checkBackendUrl(allowInternal: boolean): { base: string; error?: string } {
  const raw = process.env.MEDUSA_BACKEND_URL
  const isProduction = process.env.NODE_ENV === "production" && !allowInternal

  if (!raw?.trim()) {
    return {
      base: `${publicUrl("MEDUSA_BACKEND_URL")}/static`,
      error: isProduction
        ? "MEDUSA_BACKEND_URL ist nicht gesetzt. Die Bild-URLs wuerden auf " +
          "localhost zeigen und waeren von aussen nicht abrufbar."
        : undefined,
    }
  }

  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return {
      base: raw,
      error: `MEDUSA_BACKEND_URL ist keine gueltige URL: "${raw}"`,
    }
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { base: raw, error: `MEDUSA_BACKEND_URL braucht http oder https: "${raw}"` }
  }

  const base = `${raw.replace(/\/+$/, "")}/static`

  if (isProduction && LOOPBACK_HOSTS.includes(url.hostname)) {
    return {
      base,
      error:
        `MEDUSA_BACKEND_URL zeigt auf "${url.hostname}" — das gilt nur ` +
        "innerhalb der Maschine bzw. des Docker-Netzes. Browser koennten die " +
        "Bilder nie laden. Erwartet wird die oeffentliche Adresse, etwa " +
        "https://api.jibbit.ch.",
    }
  }

  return { base }
}

/** metadata ist freies JSON, darum defensiv gelesen. */
function readImageSources(metadata: Record<string, unknown> | null): ImageSources {
  const raw = metadata?.image_sources
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {}
  }

  const out: ImageSources = {}
  for (const [source, value] of Object.entries(raw as Record<string, unknown>)) {
    const entry = value as Partial<UploadedSource> | null
    if (entry && typeof entry.image === "string" && entry.image) {
      out[source] = {
        image: entry.image,
        ...(typeof entry.fallback === "string" && entry.fallback
          ? { fallback: entry.fallback }
          : {}),
      }
    }
  }
  return out
}

export default async function importProductImages({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const opts = parseScriptArgs(args)

  const mode = resolveRunMode(
    opts,
    { values: ["dir"], flags: ["allow-internal-url"], file: ".json" },
    logger
  )
  if (!mode) {
    return
  }
  const { dryRun } = mode

  const mappingFile = opts.file(".json")
  if (!mappingFile) {
    logger.error("Pfad zu product-images.json fehlt.")
    return
  }

  const imageDir = resolve(
    opts.value("dir") ?? join(dirname(resolve(mappingFile)), "produktbilder")
  )

  // Zuerst: Eine falsche Backend-URL ist hinterher nicht mehr reparierbar.
  const backendUrl = checkBackendUrl(opts.flag("allow-internal-url"))
  if (backendUrl.error) {
    logger.error(backendUrl.error)
    logger.error(
      "Nichts hochgeladen. Die URL wird beim Upload in die Datenbank " +
        "geschrieben und ist danach nur durch erneutes Hochladen aller Bilder " +
        "zu aendern."
    )
    return
  }
  logger.info(`Bild-URLs werden lauten: ${backendUrl.base}/<datei>`)

  const mapping: ImageMapping = JSON.parse(readFileSync(resolve(mappingFile), "utf8"))

  if (!mapping.produkte?.length) {
    logger.warn("Die Zuordnung enthält keine Produkte.")
    return
  }

  if (!existsSync(imageDir)) {
    logger.error(
      `Bildordner nicht gefunden: ${imageDir}\n` +
        "Im Container liegt er nicht automatisch vor — vorher:\n" +
        "  docker compose cp ./backend/media medusa:/app/media"
    )
    return
  }

  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "title", "thumbnail", "metadata", "images.*"],
  })

  const byTitle = new Map<string, ProductRow>()
  for (const p of products as ProductRow[]) {
    byTitle.set(p.title, p)
  }

  const notFound: string[] = []
  const missingFiles: string[] = []
  const unchanged: string[] = []
  const planned: {
    product: ProductRow
    sources: string[]
    /** Noch nicht hochgeladen. */
    toUpload: string[]
  }[] = []

  for (const entry of mapping.produkte) {
    const product = byTitle.get(entry.product)
    if (!product) {
      notFound.push(entry.product)
      continue
    }

    const known = readImageSources(product.metadata)
    const sources: string[] = []
    const toUpload: string[] = []

    for (const file of entry.bilder) {
      const stem = basename(file, extname(file))
      const primary = join(imageDir, `${stem}.webp`)

      if (!known[file] && !existsSync(primary)) {
        // Kein Grund, den Rest des Laufs abzubrechen.
        missingFiles.push(`${entry.product}: ${stem}.webp`)
        continue
      }

      sources.push(file)
      if (!known[file]) {
        toUpload.push(file)
      }
    }

    if (!sources.length) {
      continue
    }

    // Ohne diese Prüfung würde jeder Lauf die Bildzeilen löschen und neu anlegen.
    const desiredUrls = sources.map((s) => known[s]?.image)
    const currentUrls = (product.images ?? []).map((i) => i.url)
    const alreadyCorrect =
      !toUpload.length &&
      desiredUrls.length === currentUrls.length &&
      desiredUrls.every((url, i) => url === currentUrls[i]) &&
      product.thumbnail === desiredUrls[0]

    if (alreadyCorrect) {
      unchanged.push(entry.product)
      continue
    }

    planned.push({ product, sources, toUpload })
  }

  if (notFound.length) {
    logger.warn(
      `${notFound.length} Produkte aus der Zuordnung gibt es im Shop nicht ` +
        "(Titel muss exakt übereinstimmen):"
    )
    notFound.forEach((n) => logger.warn(`  ${n}`))
  }

  if (missingFiles.length) {
    logger.warn(`${missingFiles.length} aufbereitete Dateien fehlen in ${imageDir}:`)
    missingFiles.forEach((m) => logger.warn(`  ${m}`))
  }

  if (unchanged.length) {
    logger.info(`${unchanged.length} Produkte sind bereits aktuell — nichts zu tun.`)
  }

  const matched = mapping.produkte.length - notFound.length
  logger.info(
    `${matched} von ${byTitle.size} Produkten haben ein Foto; ` +
      `${byTitle.size - matched} bekommen den generierten Platzhalter der ` +
      "Storefront."
  )

  if (!planned.length) {
    logger.info("Nichts anzulegen.")
    return
  }

  if (dryRun) {
    logger.info("— Probelauf, es wird nichts hochgeladen und nichts geschrieben —")
    for (const p of planned) {
      logger.info(`  ${p.product.title}`)
      for (const s of p.sources) {
        const mark = p.toUpload.includes(s) ? "neu " : "hat "
        logger.info(`     ${mark}${s}${s === p.sources[0] ? "   (Vorschaubild)" : ""}`)
      }
    }
    const uploads = planned.reduce((n, p) => n + p.toUpload.length, 0)
    logger.info(
      `Würde ${uploads} Bilder hochladen (je eine WebP- und eine ` +
        `Rückfall-Fassung) und ${planned.length} Produkte aktualisieren.`
    )
    logger.info(applyHint(args))
    return
  }

  let uploadedCount = 0

  for (const { product, sources, toUpload } of planned) {
    const known = readImageSources(product.metadata)

    for (const file of toUpload) {
      const stem = basename(file, extname(file))

      const fallbackExt = FALLBACK_EXTENSIONS.find((ext) =>
        existsSync(join(imageDir, `${stem}${ext}`))
      )

      const toSend = [
        { path: join(imageDir, `${stem}.webp`), name: `${stem}.webp` },
        ...(fallbackExt
          ? [
              {
                path: join(imageDir, `${stem}${fallbackExt}`),
                name: `${stem}${fallbackExt}`,
              },
            ]
          : []),
      ]

      const { result } = await uploadFilesWorkflow(container).run({
        input: {
          files: toSend.map((f) => ({
            filename: f.name,
            mimeType: MIME_TYPES[extname(f.name)] ?? "application/octet-stream",
            content: readFileSync(f.path).toString("base64"),
            access: "public" as const,
          })),
        },
      })

      known[file] = {
        image: result[0].url,
        ...(result[1] ? { fallback: result[1].url } : {}),
      }
      uploadedCount += result.length
    }

    const urls = sources.map((s) => known[s].image)

    await updateProductsWorkflow(container).run({
      input: {
        products: [
          {
            id: product.id,
            thumbnail: urls[0],
            images: urls.map((url) => ({ url })),
            // `metadata` wird als Ganzes ersetzt, nicht zusammengeführt.
            metadata: { ...(product.metadata ?? {}), image_sources: known },
          },
        ],
      },
    })

    logger.info(
      `${product.title}: ${urls.length} Bilder, Vorschaubild ${basename(urls[0])}`
    )
  }

  logger.info(
    `${uploadedCount} Dateien hochgeladen, ${planned.length} Produkte aktualisiert.`
  )
}
