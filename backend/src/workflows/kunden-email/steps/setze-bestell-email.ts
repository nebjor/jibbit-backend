import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"

import {
  BestellEmailInput,
  setzeBestellEmail,
  setzeBestellEmailZurueck,
} from "../../../lib/kunden-email-daten"

export const setzeBestellEmailStep = createStep(
  "setze-bestell-email",
  async (input: BestellEmailInput, { container }) => {
    const vorher = await setzeBestellEmail(container, input)
    return new StepResponse(
      vorher.map((o) => o.id),
      vorher
    )
  },
  async (vorher, { container }) => {
    await setzeBestellEmailZurueck(container, vorher)
  }
)
