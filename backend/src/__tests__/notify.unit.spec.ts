import { describeError, sendEmail } from "../lib/notify"

const logger = () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }) as any

function containerWith(createNotifications: jest.Mock, log = logger()) {
  return {
    log,
    container: {
      resolve: (key: string) => (key === "logger" ? log : { createNotifications }),
    } as any,
  }
}

const message = {
  to: "anna@example.ch",
  template: "order-confirmation",
  trigger: "order.placed",
  content: { subject: "s", text: "t", html: "<p>t</p>" },
}

describe("sendEmail", () => {
  it("übergibt Inhalt und Metadaten an das Notification-Modul", async () => {
    const create = jest.fn().mockResolvedValue([])
    const { container } = containerWith(create)
    await expect(sendEmail(container, { ...message, resourceId: "order_1" })).resolves.toBe(true)
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "anna@example.ch",
        channel: "email",
        template: "order-confirmation",
        trigger_type: "order.placed",
        resource_id: "order_1",
        content: message.content,
      })
    )
  })

  it("wirft nie und loggt ohne Empfängeradresse", async () => {
    const create = jest
      .fn()
      .mockRejectedValue(new Error("Failed to send: 550 anna@example.ch rejected"))
    const { container, log } = containerWith(create)
    await expect(sendEmail(container, message)).resolves.toBe(false)
    const logged = log.error.mock.calls[0][0] as string
    expect(logged).toContain("order-confirmation")
    expect(logged).toContain("550")
    expect(logged).not.toContain("anna@example.ch")
  })
})

describe("describeError", () => {
  it("ersetzt Adressen und kommt mit Nicht-Errors klar", () => {
    expect(describeError(new Error("to <a.b@c.ch> failed"))).toBe("Error: to <<adresse>> failed")
    expect(describeError("x")).toBe("unbekannter Fehler")
  })
})
