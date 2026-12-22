/**
 * Führt nach der Anmeldung zur Einrichtung der 2FA. Ohne 2FA beantwortet der
 * Server fast alles mit 401, und das Dashboard landet dann wieder hier.
 */
import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { Alert } from "@medusajs/ui"
import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"

import { sdk } from "../lib/sdk"

const Admin2faLoginWidget = () => {
  const navigate = useNavigate()
  const [meldung, setMeldung] = useState<string | null>(null)

  useEffect(() => {
    sdk.auth.mfa.list().then(
      ({ mfa_factors }) => {
        if (!mfa_factors.some((f) => f.status === "enabled")) {
          navigate("/settings/profile", { replace: true })
        }
      },
      // 401 heisst nur «nicht angemeldet», 403 erklärt ein gesperrtes Konto.
      (fehler) => setMeldung(fehler.status === 403 ? fehler.message : null)
    )
  }, [navigate])

  return meldung ? <Alert variant="error">{meldung}</Alert> : null
}

export const config = defineWidgetConfig({
  zone: "login.before",
})

export default Admin2faLoginWidget
