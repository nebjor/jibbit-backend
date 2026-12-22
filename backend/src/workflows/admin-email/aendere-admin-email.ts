import { createWorkflow, transform } from "@medusajs/framework/workflows-sdk"
import { updateUsersWorkflow } from "@medusajs/medusa/core-flows"

import { setzeLoginAdresseStep } from "../kunden-email/steps/setze-login-adresse"

type Input = {
  user_id: string
  /** ID der `provider_identity`-Zeile. */
  anmeldung_id: string
  neu: string
}

/** Beide Orte oder keiner, siehe docs/admin-email-aendern.md. */
export const aendereAdminEmailWorkflow = createWorkflow(
  "aendere-admin-email",
  function (input: Input) {
    updateUsersWorkflow.runAsStep({
      input: transform({ input }, ({ input }) => ({
        // Medusas Typ lässt `email` weg, der Dienst schreibt und der Workflow
        // stellt sie bei einem Fehler wieder her.
        updates: [{ id: input.user_id, email: input.neu } as { id: string }],
      })),
    })
    setzeLoginAdresseStep(
      transform({ input }, ({ input }) => ({ id: input.anmeldung_id, neu: input.neu }))
    )
  }
)
