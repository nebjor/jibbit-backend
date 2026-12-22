import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import {
  Probe,
  Tier,
  collectQuantityBreakpoints,
  restrictedPriceListIds,
  tiersFromProbes,
} from "./tiers"

/**
 * GET /store/price-tiers?variant_id=…&variant_id=…&currency_code=chf
 * /store/products liefert immer nur den Preis für Menge 1. Wie die Stufen entstehen und warum keine
 * Händlerpreise durchsickern: ./tiers.ts
 * Reine Anzeige, nie Grundlage einer Preisberechnung im Client.
 */

const MAX_VARIANTS = 50

type PriceRow = {
  min_quantity?: number | string | null
  max_quantity?: number | string | null
  price_list_id?: string | null
}

type CalculatedPriceSet = {
  id: string
  calculated_amount?: number | string | null
  original_amount?: number | string | null
  currency_code?: string | null
  calculated_price?: { price_list_id?: string | null } | null
  original_price?: { price_list_id?: string | null } | null
}

/**
 * «Gast, Mitglied keiner Kundengruppe», für Anfragen ohne region_id. Medusa prüft die Regeln einer
 * Preisliste nur, wenn der Kontext ausser `quantity` und `currency_code` weitere Attribute enthält
 * (@medusajs/pricing, repositories/pricing.js); sonst rutschte auch eine auf Kundengruppen
 * eingeschränkte Liste durch. Der Marker erfüllt nie eine echte Regel.
 */
const GUEST_CONTEXT = { "customer.groups.id": ["__guest__"] }

function asArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === "string")
  }
  return typeof value === "string" ? [value] : []
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const variantIds = [...new Set(asArray(req.query.variant_id))]

  if (!variantIds.length) {
    res.status(400).json({ message: "variant_id is required" })
    return
  }

  if (variantIds.length > MAX_VARIANTS) {
    res.status(400).json({
      message: `Too many variants requested (max ${MAX_VARIANTS})`,
    })
    return
  }

  const regionId =
    typeof req.query.region_id === "string" ? req.query.region_id : undefined

  let currencyCode =
    typeof req.query.currency_code === "string"
      ? req.query.currency_code.toLowerCase()
      : undefined

  if (!currencyCode && regionId) {
    const regionService = req.scope.resolve(Modules.REGION)
    const region = await regionService.retrieveRegion(regionId, {
      select: ["currency_code"],
    })
    currencyCode = region?.currency_code?.toLowerCase()
  }

  if (!currencyCode) {
    res
      .status(400)
      .json({ message: "Either currency_code or region_id is required" })
    return
  }

  // Variante → Price Set, wie getVariantPricingLinkStep im Core.
  const link = req.scope.resolve(ContainerRegistrationKeys.LINK) as {
    getLinkModule: (
      a: string,
      ak: string,
      b: string,
      bk: string
    ) => { list: (f: object, c: object) => Promise<Record<string, string>[]> }
  }

  const linkService = link.getLinkModule(
    Modules.PRODUCT,
    "variant_id",
    Modules.PRICING,
    "price_set_id"
  )

  const links = await linkService.list(
    { variant_id: variantIds },
    { select: ["variant_id", "price_set_id"] }
  )

  const priceSetToVariant = new Map(
    links.map((l) => [l.price_set_id, l.variant_id])
  )

  const tiers: Record<string, Tier[]> = Object.fromEntries(
    variantIds.map((id) => [id, []])
  )

  if (!priceSetToVariant.size) {
    res.json({ tiers })
    return
  }

  const pricingService = req.scope.resolve(Modules.PRICING)
  const priceSetIds = [...priceSetToVariant.keys()]

  // Nur für die Mengen, Beträge werden hieraus nie übernommen (siehe tiers.ts).
  const priceRows = (await pricingService.listPrices(
    {
      price_set_id: priceSetIds,
      currency_code: currencyCode,
    },
    {
      select: ["id", "min_quantity", "max_quantity", "price_list_id"],
      take: null,
    }
  )) as unknown as PriceRow[]

  // Listen, deren Regeln dieser anonyme Request nicht erfüllen kann: weder Mengen daraus noch
  // Preise.
  const priceListIds = [
    ...new Set(
      priceRows
        .map((row) => row.price_list_id)
        .filter((id): id is string => typeof id === "string")
    ),
  ]

  const priceLists = priceListIds.length
    ? ((await pricingService.listPriceLists(
        { id: priceListIds },
        { relations: ["price_list_rules"], take: null }
      )) as unknown as {
        id: string
        price_list_rules?: { attribute: string }[] | null
      }[])
    : []

  const restrictedLists = restrictedPriceListIds(
    priceLists,
    regionId ? ["region_id"] : []
  )

  const breakpoints = collectQuantityBreakpoints(
    priceRows.filter(
      (row) => !row.price_list_id || !restrictedLists.has(row.price_list_id)
    )
  )

  // Bewusst ohne customer_id: Die Route darf nur sehen, was jeder Gast bezahlt. Der Kontext braucht
  // immer region_id oder den Gast-Marker, siehe GUEST_CONTEXT.
  const baseContext: Record<string, unknown> = {
    currency_code: currencyCode,
  }
  if (regionId) {
    baseContext.region_id = regionId
  } else {
    Object.assign(baseContext, GUEST_CONTEXT)
  }

  const probesByQuantity = await Promise.all(
    breakpoints.map(async (quantity) => {
      const calculated = (await pricingService.calculatePrices(
        { id: priceSetIds },
        { context: { ...baseContext, quantity } as never }
      )) as unknown as CalculatedPriceSet[]
      return { quantity, calculated }
    })
  )

  const probesByVariant = new Map<string, Probe[]>(
    variantIds.map((id) => [id, []])
  )

  const toAmount = (value: number | string | null | undefined): number | null =>
    value === null || value === undefined ? null : Number(value)

  for (const { quantity, calculated } of probesByQuantity) {
    const byPriceSet = new Map(calculated.map((c) => [c.id, c]))
    for (const [priceSetId, variantId] of priceSetToVariant) {
      const hit = byPriceSet.get(priceSetId)
      let amount = toAmount(hit?.calculated_amount)

      // Zweiter Riegel: Ein Gewinner aus einer eingeschränkten Liste wird verworfen, dann zählt der
      // reguläre Preis oder keiner.
      const winnerList = hit?.calculated_price?.price_list_id ?? null
      if (winnerList && restrictedLists.has(winnerList)) {
        const originalList = hit?.original_price?.price_list_id ?? null
        amount =
          originalList && restrictedLists.has(originalList)
            ? null
            : toAmount(hit?.original_amount)
      }

      probesByVariant.get(variantId)?.push({
        quantity,
        amount,
        original_amount: amount === null ? null : toAmount(hit?.original_amount),
        currency_code: hit?.currency_code ?? null,
      })
    }
  }

  for (const [variantId, probes] of probesByVariant) {
    tiers[variantId] = tiersFromProbes(probes, currencyCode)
  }

  res.json({ tiers })
}
