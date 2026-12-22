/**
 * Seed für einen Schweizer Shop. Wiederholbar: Vorhandenes wird geprüft und nicht doppelt angelegt.
 * Medusa speichert Beträge als Dezimalzahlen: CHF 27.00 ist 27, nicht 2700.
 */

import { CreateInventoryLevelInput, ExecArgs } from "@medusajs/framework/types";
import {
  ContainerRegistrationKeys,
  Modules,
  ProductStatus,
} from "@medusajs/framework/utils";
import {
  createApiKeysWorkflow,
  createInventoryLevelsWorkflow,
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
  createStockLocationsWorkflow,
  createTaxRegionsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateStoresWorkflow,
} from "@medusajs/medusa/core-flows";

import {
  isZahlsPluginConfigured,
  ZAHLS_PROVIDER_ID,
} from "../lib/zahls-plugin";
import {
  PICKUP_FULFILLMENT_OPTION_ID,
  PICKUP_TYPE_CODE,
} from "../lib/pickup";
import { getShopConfig } from "../lib/shop-config";

// Bewusst nicht aus .medusa/types: Die Datei wird generiert und fehlt vor dem ersten Build.
type SeedApiKey = { id: string };

const CURRENCY = "chf";
const COUNTRY = "ch";
const SALES_CHANNEL_NAME = "Default Sales Channel";
const REGION_NAME = "Schweiz";
const STOCK_LOCATION_NAME = "Lager Zürich";
const FULFILLMENT_SET_NAME = "Versand Schweiz";
const FULFILLMENT_PROVIDER_ID = "swiss-shipping_swiss-shipping";
// Genau dieser Name steht auch im Admin.
const PICKUP_OPTION_NAME = "Abholung im Laden";

export default async function seedJibbitData({ container }: ExecArgs) {
  const shop = getShopConfig();
  const pickupAddress = shop.pickupAddressLines.slice(1).join(", ");
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const link = container.resolve(ContainerRegistrationKeys.LINK);
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const fulfillmentModuleService = container.resolve(Modules.FULFILLMENT);
  const salesChannelModuleService = container.resolve(Modules.SALES_CHANNEL);
  const storeModuleService = container.resolve(Modules.STORE);
  const regionModuleService = container.resolve(Modules.REGION);
  const stockLocationModuleService = container.resolve(Modules.STOCK_LOCATION);
  const taxModuleService = container.resolve(Modules.TAX);

  logger.info("Seeding store data (CHF)...");
  const [store] = await storeModuleService.listStores();

  let defaultSalesChannel = await salesChannelModuleService.listSalesChannels({
    name: SALES_CHANNEL_NAME,
  });

  if (!defaultSalesChannel.length) {
    const { result: salesChannelResult } = await createSalesChannelsWorkflow(
      container
    ).run({
      input: {
        salesChannelsData: [{ name: SALES_CHANNEL_NAME }],
      },
    });
    defaultSalesChannel = salesChannelResult;
  }

  await updateStoresWorkflow(container).run({
    input: {
      selector: { id: store.id },
      update: {
        supported_currencies: [
          {
            currency_code: CURRENCY,
            is_default: true,
            // Erzeugt die price_preference. Ohne sie schlägt Medusa einen Steuersatz auf den
            // gepflegten Preis auf. Das Flag an der Region allein genügt nicht, weil unsere Preise
            // an der Währung hängen.
            is_tax_inclusive: true,
          },
        ],
        default_sales_channel_id: defaultSalesChannel[0].id,
      },
    },
  });

  logger.info("Seeding region data (Schweiz / CHF)...");

  const existingRegions = await regionModuleService.listRegions({
    name: REGION_NAME,
  });

  let region = existingRegions[0];

  if (!region) {
    const { result: regionResult } = await createRegionsWorkflow(container).run({
      input: {
        regions: [
          {
            name: REGION_NAME,
            currency_code: CURRENCY,
            countries: [COUNTRY],
            // Gepflegte Preise sind Endpreise.
            is_tax_inclusive: true,
            // createRegionsWorkflow prüft jede ID gegen die geladenen Provider; ohne ZAHLS_*-Werte
            // schlüge der Seed fehl. Eine bestehende Region ändert der Seed nicht: dort zahls.ch im
            // Admin hinzufügen.
            payment_providers: [
              // Autorisiert ohne Geldfluss, nur für Dev und CI. In Produktion von der Region
              // nehmen.
              "pp_system_default",
              ...(isZahlsPluginConfigured(process.env)
                ? [ZAHLS_PROVIDER_ID]
                : []),
            ],
          },
        ],
      },
    });
    region = regionResult[0];
  } else {
    logger.info(`Region "${REGION_NAME}" exists — skipped.`);
  }
  logger.info("Finished seeding regions.");

  // jibbit ist nicht mehrwertsteuerpflichtig: Steuerregion ohne Steuersatz.
  logger.info("Seeding tax region (CH, ohne MwSt.)...");

  const existingTaxRegions = await taxModuleService.listTaxRegions({
    country_code: COUNTRY,
  });

  if (!existingTaxRegions.length) {
    await createTaxRegionsWorkflow(container).run({
      input: [
        {
          country_code: COUNTRY,
          provider_id: "tp_system",
        },
      ],
    });
  } else {
    logger.info("Tax region 'ch' exists — skipped.");
  }
  logger.info("Finished seeding tax regions.");

  logger.info("Seeding stock location (Schweiz)...");

  const existingLocations = await stockLocationModuleService.listStockLocations(
    { name: STOCK_LOCATION_NAME }
  );

  let stockLocation = existingLocations[0];

  if (!stockLocation) {
    const { result: stockLocationResult } = await createStockLocationsWorkflow(
      container
    ).run({
      input: {
        locations: [
          {
            name: STOCK_LOCATION_NAME,
            address: {
              city: "Zürich",
              country_code: "CH",
              postal_code: "8005",
              address_1: "Hardturmstrasse 1",
            },
          },
        ],
      },
    });
    stockLocation = stockLocationResult[0];

    await link.create({
      [Modules.STOCK_LOCATION]: {
        stock_location_id: stockLocation.id,
      },
      [Modules.FULFILLMENT]: {
        fulfillment_provider_id: FULFILLMENT_PROVIDER_ID,
      },
    });
  } else {
    logger.info(`Stock location "${STOCK_LOCATION_NAME}" exists — skipped.`);
  }

  await updateStoresWorkflow(container).run({
    input: {
      selector: { id: store.id },
      update: {
        default_location_id: stockLocation.id,
      },
    },
  });

  logger.info("Seeding fulfillment data (swiss-shipping)...");

  const shippingProfiles = await fulfillmentModuleService.listShippingProfiles({
    type: "default",
  });
  let shippingProfile = shippingProfiles.length ? shippingProfiles[0] : null;

  if (!shippingProfile) {
    const { result: shippingProfileResult } =
      await createShippingProfilesWorkflow(container).run({
        input: {
          data: [
            {
              name: "Default Shipping Profile",
              type: "default",
            },
          ],
        },
      });
    shippingProfile = shippingProfileResult[0];
  }

  const existingSets = await fulfillmentModuleService.listFulfillmentSets(
    { name: FULFILLMENT_SET_NAME },
    { relations: ["service_zones"] }
  );

  let fulfillmentSet = existingSets[0];

  if (!fulfillmentSet) {
    fulfillmentSet = await fulfillmentModuleService.createFulfillmentSets({
      name: FULFILLMENT_SET_NAME,
      type: "shipping",
      service_zones: [
        {
          name: "Schweiz",
          geo_zones: [
            {
              country_code: COUNTRY,
              type: "country",
            },
          ],
        },
      ],
    });

    await link.create({
      [Modules.STOCK_LOCATION]: {
        stock_location_id: stockLocation.id,
      },
      [Modules.FULFILLMENT]: {
        fulfillment_set_id: fulfillmentSet.id,
      },
    });

    // Eine `calculated` Option; den Preis rechnet SwissShippingProviderService.calculatePrice().
    // Nicht zwei FLAT Optionen mit `item_total`-Regeln: Medusa vergleicht Werte, die Date.parse
    // versteht, als Datum (@medusajs/fulfillment, utils.js, isContextValid). `"5" gte "100"` ist
    // damit wahr, und kleine Warenkörbe bekämen Gratisversand.
    await createShippingOptionsWorkflow(container).run({
      input: [
        {
          name: "Standardversand Schweiz",
          price_type: "calculated",
          provider_id: FULFILLMENT_PROVIDER_ID,
          service_zone_id: fulfillmentSet.service_zones[0].id,
          shipping_profile_id: shippingProfile.id,
          type: {
            label: "Standard",
            // Bewusst ohne Preise: Der Text wird einmal in die Datenbank geschrieben und zieht bei
            // einer Tarifänderung nicht mit.
            description: "Schweizer Post, 2–3 Werktage",
            code: "standard",
          },
          // `calculated` Optionen führen keine hinterlegten Preise.
          rules: [
            {
              attribute: "enabled_in_store",
              value: "true",
              operator: "eq",
            },
            {
              attribute: "is_return",
              value: "false",
              operator: "eq",
            },
          ],
        },
      ],
    });
  } else {
    logger.info(`Fulfillment set "${FULFILLMENT_SET_NAME}" exists — skipped.`);
  }

  // Auf derselben Service-Zone, kein eigenes Pickup-Set (docs/abholung-im-laden.md). Eigener Block,
  // damit auch eine bestehende Installation die Option beim nächsten Lauf bekommt.
  const pickupServiceZoneId = fulfillmentSet.service_zones?.[0]?.id;
  if (pickupServiceZoneId) {
    const existingOptions = await fulfillmentModuleService.listShippingOptions(
      { service_zone: { id: pickupServiceZoneId } },
      { relations: ["type"] }
    );
    const hasPickup = existingOptions.some(
      (option) =>
        option.type?.code === PICKUP_TYPE_CODE ||
        (option.data as Record<string, unknown> | null)?.["pickup"] === true
    );
    if (!hasPickup) {
      await createShippingOptionsWorkflow(container).run({
        input: [
          {
            name: PICKUP_OPTION_NAME,
            price_type: "flat",
            provider_id: FULFILLMENT_PROVIDER_ID,
            service_zone_id: pickupServiceZoneId,
            shipping_profile_id: shippingProfile.id,
            type: {
              label: "Abholung",
              description: `Abholung im Laden, ${pickupAddress} – gratis`,
              code: PICKUP_TYPE_CODE,
            },
            data: {
              id: PICKUP_FULFILLMENT_OPTION_ID,
              pickup: true,
              address: pickupAddress,
            },
            // Medusa wählt den Regionspreis, wenn es einen gibt, sonst den Währungspreis.
            prices: [
              { currency_code: CURRENCY, amount: 0 },
              { region_id: region.id, amount: 0 },
            ],
            rules: [
              { attribute: "enabled_in_store", value: "true", operator: "eq" },
              { attribute: "is_return", value: "false", operator: "eq" },
            ],
          },
        ],
      });
      logger.info(`Shipping option "${PICKUP_OPTION_NAME}" created.`);
    } else {
      logger.info(`Shipping option "${PICKUP_OPTION_NAME}" exists — skipped.`);
    }
  }
  logger.info("Finished seeding fulfillment data.");

  await linkSalesChannelsToStockLocationWorkflow(container).run({
    input: {
      id: stockLocation.id,
      add: [defaultSalesChannel[0].id],
    },
  });
  logger.info("Finished seeding stock location data.");

  logger.info("Seeding publishable API key data...");
  let publishableApiKey: SeedApiKey | null = null;
  const { data } = await query.graph({
    entity: "api_key",
    fields: ["id"],
    filters: {
      type: "publishable",
    },
  });

  publishableApiKey = data?.[0];

  if (!publishableApiKey) {
    const {
      result: [publishableApiKeyResult],
    } = await createApiKeysWorkflow(container).run({
      input: {
        api_keys: [
          {
            title: `${shop.storeName} Webshop`,
            type: "publishable",
            created_by: "",
          },
        ],
      },
    });

    publishableApiKey = publishableApiKeyResult as SeedApiKey;
  }

  await linkSalesChannelsToApiKeyWorkflow(container).run({
    input: {
      id: publishableApiKey.id,
      add: [defaultSalesChannel[0].id],
    },
  });
  logger.info("Finished seeding publishable API key data.");

  logger.info("Seeding product data (Headshop-Sortiment)...");

  const CATEGORY_NAMES = [
    "Papers",
    "Filter & Tips",
    "Aschenbecher",
    "Kräutermischungen",
  ];

  // listProductCategories() liefert die Zeilen ohne `name`; ein Vergleich darauf schlüge still
  // fehl. query.graph wählt das Feld ausdrücklich.
  const { data: existingCategories } = await query.graph({
    entity: "product_category",
    fields: ["id", "name"],
  });

  const missingCategories = CATEGORY_NAMES.filter(
    (name) => !existingCategories.some((cat: any) => cat.name === name)
  );

  let categories: { id: string; name: string }[] = existingCategories.filter(
    (cat: any) => CATEGORY_NAMES.includes(cat.name)
  );

  if (missingCategories.length) {
    const { result: categoryResult } = await createProductCategoriesWorkflow(
      container
    ).run({
      input: {
        product_categories: missingCategories.map((name) => ({
          name,
          is_active: true,
        })),
      },
    });
    categories = [...existingCategories, ...categoryResult];
  }

  const categoryId = (name: string): string => {
    const found = categories.find((cat) => cat.name === name);
    if (!found) {
      throw new Error(`Seed: product category "${name}" not found.`);
    }
    return found.id;
  };

  /** Preise in Franken. Bilder pflegt der Betreiber im Admin nach. */
  const productDefinitions = [
    {
      title: "RAW Classic King Size Slim",
      handle: "raw-classic-king-size-slim",
      category: "Papers",
      description:
        "Ungebleichte Blättchen aus reinem Naturfaser-Hanf. RAW Classic ist der Klassiker unter den King Size Slim Papers — dünn, langsam abbrennend, ohne Chlor und ohne Farbstoffe. 32 Blatt pro Heftchen.",
      weight: 12,
      variants: [
        { title: "1 Heftchen", sku: "RAW-CLS-KSS-1", price: 2.5 },
        { title: "5er Pack", sku: "RAW-CLS-KSS-5", price: 11.5 },
        { title: "Box (50 Heftchen)", sku: "RAW-CLS-KSS-50", price: 99 },
      ],
    },
    {
      title: "RAW Black Organic Hemp 1 1/4",
      handle: "raw-black-organic-hemp-1-1-4",
      category: "Papers",
      description:
        "Die dünnsten Papers von RAW: Organic Hemp im Black-Finish, 1 1/4 Format. Bio-Hanf, ungebleicht, mit natürlichem Gummi-Arabikum-Streifen. 50 Blatt pro Heftchen.",
      weight: 10,
      variants: [
        { title: "1 Heftchen", sku: "RAW-BLK-114-1", price: 2.9 },
        { title: "5er Pack", sku: "RAW-BLK-114-5", price: 13.5 },
      ],
    },
    {
      title: "Elements Ultra Thin Rice King Size Slim",
      handle: "elements-ultra-thin-rice-kss",
      category: "Papers",
      description:
        "Blättchen aus Reisstroh, die praktisch rückstandsfrei abbrennen — es bleibt nur feine Asche. Gummierung aus Zuckersaft. 32 Blatt pro Heftchen.",
      weight: 11,
      variants: [
        { title: "1 Heftchen", sku: "ELE-UTR-KSS-1", price: 2.9 },
        { title: "5er Pack", sku: "ELE-UTR-KSS-5", price: 13.5 },
      ],
    },
    {
      title: "OCB Premium Black King Size Slim",
      handle: "ocb-premium-black-kss",
      category: "Papers",
      description:
        "Der französische Klassiker. Ultradünnes, langsam abbrennendes Papier mit gleichmässigem Zug. 32 Blatt pro Heftchen.",
      weight: 11,
      variants: [
        { title: "1 Heftchen", sku: "OCB-PRB-KSS-1", price: 2.4 },
        { title: "5er Pack", sku: "OCB-PRB-KSS-5", price: 10.9 },
        { title: "Box (50 Heftchen)", sku: "OCB-PRB-KSS-50", price: 94 },
      ],
    },
    {
      title: "Smoking Blue King Size",
      handle: "smoking-blue-king-size",
      category: "Papers",
      description:
        "Spanische Papers mit mittlerer Grammatur — etwas robuster als Ultra-Thin und dadurch angenehm zu drehen. 33 Blatt pro Heftchen.",
      weight: 12,
      variants: [
        { title: "1 Heftchen", sku: "SMK-BLU-KS-1", price: 2.2 },
        { title: "5er Pack", sku: "SMK-BLU-KS-5", price: 9.9 },
      ],
    },
    {
      title: "Zig Zag Blue Regular",
      handle: "zig-zag-blue-regular",
      category: "Papers",
      description:
        "Kurzformat-Blättchen im Regular-Size. Zig Zag Blue ist seit Generationen der Standard für kurze Drehs. 50 Blatt pro Heftchen.",
      weight: 9,
      variants: [
        { title: "1 Heftchen", sku: "ZIG-BLU-REG-1", price: 1.9 },
        { title: "5er Pack", sku: "ZIG-BLU-REG-5", price: 8.5 },
      ],
    },
    {
      title: "PURIZE Aktivkohlefilter 6 mm",
      handle: "purize-aktivkohlefilter-6mm",
      category: "Filter & Tips",
      description:
        "Aktivkohlefilter mit 6 mm Durchmesser und Keramikkappen gegen Durchrutschen. Filtert Teer und Schadstoffe, ohne den Zug zu blockieren. Made in Germany.",
      weight: 60,
      variants: [
        { title: "50 Stück", sku: "PUR-AK6-50", price: 5.9 },
        { title: "100 Stück", sku: "PUR-AK6-100", price: 9.9 },
        { title: "250 Stück", sku: "PUR-AK6-250", price: 21.9 },
      ],
    },
    {
      title: "PURIZE XTRA Slim Aktivkohlefilter 5.9 mm",
      handle: "purize-xtra-slim-5-9mm",
      category: "Filter & Tips",
      description:
        "Die Slim-Variante mit 5.9 mm — passt in schlankere Drehs und behält trotzdem die volle Aktivkohle-Füllung. Mit Keramikkappen.",
      weight: 55,
      variants: [
        { title: "50 Stück", sku: "PUR-XTS-50", price: 6.5 },
        { title: "100 Stück", sku: "PUR-XTS-100", price: 10.9 },
      ],
    },
    {
      title: "RAW Perforated Tips",
      handle: "raw-perforated-tips",
      category: "Filter & Tips",
      description:
        "Ungebleichte, perforierte Filter-Tips zum Selberrollen. 50 Tips pro Heftchen, perforiert für einen sauberen Roll-In.",
      weight: 15,
      variants: [
        { title: "1 Heftchen", sku: "RAW-TIP-PER-1", price: 1.5 },
        { title: "10er Pack", sku: "RAW-TIP-PER-10", price: 12.9 },
      ],
    },
    {
      title: "Angel Filter Tips Slim",
      handle: "angel-filter-tips-slim",
      category: "Filter & Tips",
      description:
        "Schmale Kartontips im Slim-Format. Stabiler Karton, kein Nachrutschen, neutral im Geschmack. 50 Tips pro Heftchen.",
      weight: 14,
      variants: [
        { title: "1 Heftchen", sku: "ANG-TIP-SLM-1", price: 1.4 },
        { title: "10er Pack", sku: "ANG-TIP-SLM-10", price: 11.9 },
      ],
    },
    {
      title: "Greengo Kräutermischung",
      handle: "greengo-kraeutermischung",
      category: "Kräutermischungen",
      description:
        "Tabakfreie Kräutermischung aus Papaya-, Eukalyptus- und Kokosblättern. Nikotinfrei und ohne Zusatzstoffe — der Standard-Ersatz für Tabak beim Mischen.",
      weight: 30,
      variants: [
        { title: "30 g", sku: "GRG-KRM-30", price: 6.9 },
        { title: "3 x 30 g", sku: "GRG-KRM-90", price: 18.9 },
      ],
    },
    {
      title: "dubi Glasaschenbecher",
      handle: "dubi-glasaschenbecher",
      category: "Aschenbecher",
      description:
        "Schwerer Aschenbecher aus massivem Pressglas mit vier Ablagekerben. Spülmaschinenfest, standfest, unkaputtbar — der Klassiker für Tisch und Balkon.",
      weight: 620,
      variants: [
        { title: "Klar", sku: "DUB-ASB-CLR", price: 14.9 },
        { title: "Rauchglas", sku: "DUB-ASB-SMK", price: 16.9 },
      ],
    },
    {
      title: "dubi Glasaschenbecher XL",
      handle: "dubi-glasaschenbecher-xl",
      category: "Aschenbecher",
      description:
        "Die grosse Ausführung mit 16 cm Durchmesser für Runden zu mehreren. Massives Pressglas, sechs Ablagekerben, tiefe Mulde.",
      weight: 1150,
      variants: [{ title: "Klar", sku: "DUB-ASB-XL-CLR", price: 24.9 }],
    },
  ];

  // Gleicher Fallstrick wie bei den Kategorien, darum query.graph.
  const { data: allProducts } = await query.graph({
    entity: "product",
    fields: ["id", "handle"],
  });
  const existingHandles = new Set(allProducts.map((p: any) => p.handle));

  const productsToCreate = productDefinitions.filter(
    (p) => !existingHandles.has(p.handle)
  );

  if (productsToCreate.length) {
    await createProductsWorkflow(container).run({
      input: {
        products: productsToCreate.map((product) => ({
          title: product.title,
          handle: product.handle,
          description: product.description,
          category_ids: [categoryId(product.category)],
          weight: product.weight,
          status: ProductStatus.PUBLISHED,
          shipping_profile_id: shippingProfile!.id,
          options: [
            {
              title: "Variante",
              values: product.variants.map((v) => v.title),
            },
          ],
          variants: product.variants.map((variant) => ({
            title: variant.title,
            sku: variant.sku,
            options: {
              Variante: variant.title,
            },
            prices: [
              {
                amount: variant.price,
                currency_code: CURRENCY,
              },
            ],
          })),
          sales_channels: [
            {
              id: defaultSalesChannel[0].id,
            },
          ],
        })),
      },
    });
    logger.info(`Created ${productsToCreate.length} products.`);
  } else {
    logger.info("All products already exist — skipped.");
  }
  logger.info("Finished seeding product data.");

  logger.info("Seeding inventory levels...");

  const { data: inventoryItems } = await query.graph({
    entity: "inventory_item",
    fields: ["id"],
  });

  const { data: existingLevels } = await query.graph({
    entity: "inventory_level",
    fields: ["inventory_item_id", "location_id"],
  });

  const levelKey = (itemId: string, locationId: string) =>
    `${itemId}::${locationId}`;
  const seenLevels = new Set(
    existingLevels.map((lvl: any) =>
      levelKey(lvl.inventory_item_id, lvl.location_id)
    )
  );

  const inventoryLevels: CreateInventoryLevelInput[] = [];
  for (const inventoryItem of inventoryItems) {
    if (seenLevels.has(levelKey(inventoryItem.id, stockLocation.id))) {
      continue;
    }
    inventoryLevels.push({
      location_id: stockLocation.id,
      stocked_quantity: 1000,
      inventory_item_id: inventoryItem.id,
    });
  }

  if (inventoryLevels.length) {
    await createInventoryLevelsWorkflow(container).run({
      input: {
        inventory_levels: inventoryLevels,
      },
    });
    logger.info(`Created ${inventoryLevels.length} inventory levels.`);
  } else {
    logger.info("Inventory levels already present — skipped.");
  }

  logger.info("Finished seeding inventory levels data.");
  logger.info(`${shop.storeName} seed complete.`);
}
