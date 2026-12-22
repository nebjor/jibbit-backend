/** Grussformel aller Mails (src/lib/mail-gruss.ts). Alle Daten sind erfunden. */
import { renderInviteEmail } from "../lib/invite-email"
import { renderEmailKorrigiert } from "../lib/kunden-email"
import { grussHtml, grussText } from "../lib/mail-gruss"
import { renderOrderConfirmation } from "../lib/order-notification"
import { renderAdminPasswordResetEmail, renderPasswordResetEmail } from "../lib/password-reset-email"

describe("Grussformel", () => {
  const vorher = process.env.SHOP_MAIL_SIGNATURE
  beforeEach(() => {
    delete process.env.SHOP_MAIL_SIGNATURE
  })
  afterAll(() => {
    if (vorher === undefined) delete process.env.SHOP_MAIL_SIGNATURE
    else process.env.SHOP_MAIL_SIGNATURE = vorher
  })

  it("heisst bei jibbit «Liebe Grüsse, Joris»", () => {
    expect(grussText()).toEqual(["Liebe Grüsse", "Joris"])
    expect(grussHtml()).toBe("<p>Liebe Grüsse<br>Joris</p>")
  })

  it("nimmt SHOP_MAIL_SIGNATURE und maskiert HTML", () => {
    process.env.SHOP_MAIL_SIGNATURE = "Anna <b>"
    expect(grussText()).toEqual(["Liebe Grüsse", "Anna <b>"])
    expect(grussHtml()).toBe("<p>Liebe Grüsse<br>Anna &lt;b&gt;</p>")
  })

  it("steht auch unter den Mails zu Passwort, Einladung, Adressänderung und Bestellung", () => {
    const mails = [
      renderPasswordResetEmail({ storeUrl: "https://jibbit.ch", storeName: "jibbit", token: "t" }),
      renderAdminPasswordResetEmail({ backendUrl: "https://api.jibbit.ch", storeName: "jibbit", token: "t" }),
      renderInviteEmail({ backendUrl: "https://api.jibbit.ch", storeName: "jibbit", token: "t", expiresAt: new Date(Date.now() + 3_600_000) }),
      renderEmailKorrigiert({ storeName: "jibbit", firstName: "Mia", mitAnmeldung: true, bestellungen: 0 }),
      renderOrderConfirmation({ id: "order_1", display_id: 1, items: [] }, { storeName: "jibbit", backendUrl: undefined }),
    ]
    for (const mail of mails) {
      expect(mail.text).toMatch(/\nLiebe Grüsse\nJoris$/)
      expect(mail.html).toContain("<p>Liebe Grüsse<br>Joris</p>")
    }
  })
})
