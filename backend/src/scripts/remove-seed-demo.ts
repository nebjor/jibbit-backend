/**
 * Entfernt die Demo-Produkte aus seed.ts. Ohne `schreiben` ein Probelauf, siehe script-args.ts.
 *   npx medusa exec ./src/scripts/remove-seed-demo.js schreiben
 * Bewusst eine feste Liste, keine Heuristik: Sonst löscht man irgendwann echte Ware. Wer in seed.ts
 * Produkte ergänzt, muss sie hier nachtragen. Kategorien fallen nur weg, wenn danach kein Produkt
 * mehr darin liegt.
 */

import { ExecArgs } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import {
  deleteProductsWorkflow,
  deleteProductCategoriesWorkflow,
} from "@medusajs/medusa/core-flows"

import { applyHint, parseScriptArgs, resolveRunMode } from "./script-args"

const SEED_HANDLES = [
  "raw-classic-king-size-slim",
  "raw-black-organic-hemp-1-1-4",
  "elements-ultra-thin-rice-kss",
  "ocb-premium-black-kss",
  "smoking-blue-king-size",
  "zig-zag-blue-regular",
  "purize-aktivkohlefilter-6mm",
  "purize-xtra-slim-5-9mm",
  "raw-perforated-tips",
  "angel-filter-tips-slim",
  "greengo-kraeutermischung",
  "dubi-glasaschenbecher",
  "dubi-glasaschenbecher-xl",
] as const

export default async function removeSeedDemo({ container, args }: ExecArgs) {
  const logger = container.resolve("logger")
  const opts = parseScriptArgs(args)

  const mode = resolveRunMode(opts, {}, logger)
  if (!mode) {
    return
  }
  const { dryRun } = mode

  const productService = container.resolve(Modules.PRODUCT)

  const found = await productService.listProducts({
    handle: [...SEED_HANDLES],
  })

  if (!found.length) {
    logger.info("Keine Demo-Produkte gefunden — nichts zu tun.")
    return
  }

  const missing = SEED_HANDLES.filter(
    (h) => !found.some((p) => p.handle === h),
  )

  logger.info(`${found.length} Demo-Produkte gefunden:`)
  for (const p of found) {
    logger.info(`  ${p.title}  (${p.handle})`)
  }
  if (missing.length) {
    logger.info(
      `${missing.length} aus der Liste sind nicht vorhanden — vermutlich ` +
        `schon gelöscht.`,
    )
  }

  const before = await productService.listProducts({})

  if (dryRun) {
    logger.info(
      `Trockenlauf: würde ${found.length} Produkte löschen. ` +
        `Danach blieben ${before.length - found.length} übrig.`,
    )
    logger.info(applyHint(args))
  } else {
    await deleteProductsWorkflow(container).run({
      input: { ids: found.map((p) => p.id) },
    })
    logger.info(`${found.length} Demo-Produkte gelöscht.`)
  }

  // Erst nach dem Löschen zählen.
  const categoryService = container.resolve(Modules.PRODUCT)
  const categories = await categoryService.listProductCategories(
    {},
    { relations: ["products"] },
  )

  const empty = categories.filter((c) => !(c.products?.length ?? 0))

  if (!empty.length) {
    logger.info("Keine leeren Kategorien.")
    return
  }

  logger.info(`${empty.length} Kategorien ohne Produkte:`)
  for (const c of empty) {
    logger.info(`  ${c.name}  (${c.handle})`)
  }

  if (dryRun) {
    logger.info("Trockenlauf: würde diese Kategorien löschen.")
    return
  }

  await deleteProductCategoriesWorkflow(container).run({
    input: empty.map((c) => c.id),
  })

  const after = await productService.listProducts({})
  logger.info(
    `Fertig. ${empty.length} leere Kategorien gelöscht, ` +
      `${after.length} Produkte im Katalog.`,
  )
}
