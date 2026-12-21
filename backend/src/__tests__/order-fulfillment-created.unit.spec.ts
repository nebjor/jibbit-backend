/**
 * Abholung im Laden: Schon das Anlegen des Fulfillments schickt die
 * Abholbereit-Mail. Versandbestellungen bekommen dabei nichts; deren
 * Versandbestätigung bleibt bei «Als versendet markieren».
 */

import orderFulfillmentCreatedHandler, { config } from "../subscribers/order-fulfillment-created"
import shipmentCreatedHandler from "../subscribers/shipment-created"

const items = [
  { id: "orli_1", product_title: "RAW Black King Size", variant_title: "50er Box", quantity: 1, unit_price: 45.5 },
]

const pickupOrder = {
  id: "order_01PICK",
  display_id: 2001,
  email: "anna@example.ch",
  items,
  shipping_address: { first_name: "Anna", address_1: "Unterwegli 1", postal_code: "8404", city: "Winterthur" },
  shipping_methods: [{ name: "Abholung im Laden", shipping_option_id: "so_pickup", data: { pickup: true } }],
}

const shippingOrder = {
  ...pickupOrder,
  id: "order_01SHIP",
  shipping_address: { first_name: "Anna", address_1: "Bahnhofstrasse 1", postal_code: "8001", city: "Zürich" },
  shipping_methods: [{ name: "Standardversand Schweiz", shipping_option_id: "so_standard", data: {} }],
}

const fulfillment = {
  id: "ful_01PICK",
  canceled_at: null,
  order: { id: pickupOrder.id },
  items: [{ title: "50er Box", quantity: 1, line_item_id: "orli_1" }],
  labels: [],
}

function setup({
  orderRow = pickupOrder as Record<string, unknown> | undefined,
  fulfillmentRow = fulfillment as Record<string, unknown> | undefined,
  shippingOptionType = "standard",
  create = jest.fn().mockResolvedValue([]),
}: {
  orderRow?: Record<string, unknown>
  fulfillmentRow?: Record<string, unknown>
  shippingOptionType?: string
  create?: jest.Mock
} = {}) {
  const log = { error: jest.fn(), warn: jest.fn(), info: jest.fn() }
  const graph = jest.fn(async ({ entity }: { entity: string }) => ({
    data: (entity === "fulfillment"
      ? [fulfillmentRow]
      : entity === "shipping_option"
        ? [{ id: "so_x", type: { code: shippingOptionType } }]
        : [orderRow]
    ).filter(Boolean),
  }))
  const container = {
    resolve: (key: string) =>
      key === "logger" ? log : key === "query" ? { graph } : { createNotifications: create },
  }
  const fulfill = (data: Record<string, unknown>) =>
    orderFulfillmentCreatedHandler({
      event: { data, name: "order.fulfillment_created" },
      container,
    } as any)
  const ship = (data: Record<string, unknown>) =>
    shipmentCreatedHandler({ event: { data, name: "shipment.created" }, container } as any)
  return { fulfill, ship, log, graph, create }
}

const event = { order_id: pickupOrder.id, fulfillment_id: "ful_01PICK", no_notification: false }

describe("Subscriber order.fulfillment_created", () => {
  it("hört auf das Event von Medusas createOrderFulfillmentWorkflow", () => {
    expect(config.event).toBe("order.fulfillment_created")
  })

  it("Abholung: schickt die Abholbereit-Mail unter dem Schlüssel der Versandbestätigung", async () => {
    const { fulfill, graph, create } = setup()
    await fulfill(event)

    expect(graph).toHaveBeenCalledWith(
      expect.objectContaining({ entity: "fulfillment", filters: { id: "ful_01PICK" } })
    )
    expect(graph).toHaveBeenCalledWith(
      expect.objectContaining({ entity: "order", filters: { id: "order_01PICK" } })
    )
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "anna@example.ch",
        channel: "email",
        template: "pickup-ready",
        trigger_type: "order.fulfillment_created",
        resource_id: "ful_01PICK",
        idempotency_key: "shipping-confirmation:ful_01PICK",
        data: { order_id: "order_01PICK", fulfillment_id: "ful_01PICK" },
        content: expect.objectContaining({ subject: "Deine Bestellung #2001 bei jibbit ist abholbereit" }),
      })
    )
  })

  it("Abholung: erkennt sie auch ohne Marker an der Bestellung über die Shipping Option", async () => {
    const row = { ...shippingOrder, id: pickupOrder.id, shipping_methods: [{ shipping_option_id: "so_pickup", data: {} }] }
    const { fulfill, graph, create } = setup({ orderRow: row, shippingOptionType: "pickup" })
    await fulfill(event)
    expect(graph).toHaveBeenCalledWith(expect.objectContaining({ entity: "shipping_option" }))
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ template: "pickup-ready" }))
  })

  it("Versand: schickt beim Fulfillment keine Mail und loggt nichts", async () => {
    const { fulfill, create, log } = setup({
      orderRow: shippingOrder,
      fulfillmentRow: { ...fulfillment, order: { id: shippingOrder.id } },
    })
    await fulfill({ ...event, order_id: shippingOrder.id })
    expect(create).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
  })

  it("Versand ohne E-Mail: keine irreführende Warnung, weil ohnehin keine Mail fällig ist", async () => {
    const { fulfill, create, log } = setup({ orderRow: { ...shippingOrder, email: null } })
    await fulfill(event)
    expect(create).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
  })

  it("verschickt nichts, wenn die Benachrichtigung im Admin abgewählt ist", async () => {
    const { fulfill, graph, create } = setup()
    await fulfill({ ...event, no_notification: true })
    expect(graph).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it("verschickt nichts für ein storniertes Fulfillment oder eine Abholung ohne E-Mail", async () => {
    const canceled = setup({ fulfillmentRow: { ...fulfillment, canceled_at: "2026-12-21T10:00:00Z" } })
    await canceled.fulfill(event)
    expect(canceled.create).not.toHaveBeenCalled()

    const noMail = setup({ orderRow: { ...pickupOrder, email: "" } })
    await noMail.fulfill(event)
    expect(noMail.create).not.toHaveBeenCalled()
    expect(noMail.log.warn.mock.calls[0][0]).toContain("ohne E-Mail")
    expect(noMail.log.warn.mock.calls[0][0]).not.toContain("anna@example.ch")
  })

  it("nimmt die Bestellung aus der Verknüpfung, wenn das Event keine order_id trägt", async () => {
    const { fulfill, graph, create } = setup()
    await fulfill({ fulfillment_id: "ful_01PICK" })
    expect(graph).toHaveBeenCalledWith(
      expect.objectContaining({ entity: "order", filters: { id: "order_01PICK" } })
    )
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("wirft nie: weder ohne Fulfillment-ID noch wenn Laden oder Mailserver scheitern", async () => {
    const noId = setup()
    await expect(noId.fulfill({ order_id: pickupOrder.id })).resolves.toBeUndefined()
    expect(noId.graph).not.toHaveBeenCalled()

    const broken = setup()
    broken.graph.mockRejectedValue(new Error("db weg"))
    await expect(broken.fulfill(event)).resolves.toBeUndefined()
    expect(broken.create).not.toHaveBeenCalled()
    expect(broken.log.error.mock.calls[0][0]).toContain("db weg")

    const smtp = setup({ create: jest.fn().mockRejectedValue(new Error("550 anna@example.ch rejected")) })
    await expect(smtp.fulfill(event)).resolves.toBeUndefined()
    expect(smtp.log.error).toHaveBeenCalledTimes(1)
    expect(smtp.log.error.mock.calls[0][0]).not.toContain("anna@example.ch")
  })

  it("«Als versendet markieren» danach nutzt denselben Schlüssel — das Notification-Modul schickt keine zweite Mail", async () => {
    const { fulfill, ship, create } = setup()
    await fulfill(event)
    await ship({ id: "ful_01PICK", no_notification: false })
    expect(create).toHaveBeenCalledTimes(2)
    const keys = create.mock.calls.map(([n]) => n.idempotency_key)
    expect(keys).toEqual(["shipping-confirmation:ful_01PICK", "shipping-confirmation:ful_01PICK"])
  })
})
