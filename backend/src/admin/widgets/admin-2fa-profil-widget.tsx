/**
 * Ergänzt Medusas 2FA-Bereich im Profil: sagt, dass 2FA Pflicht ist, erzeugt
 * neue Notfall-Codes und löst den Handywechsel ohne altes Handy (Medusas
 * «Deaktivieren» nimmt nur App-Codes an). Siehe docs/admin-2fa.md.
 */
import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { Alert, Button, Container, Copy, Heading, Input, Text, toast, usePrompt } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { sdk } from "../lib/sdk"

// Derselbe Schlüssel wie im Dashboard (hooks/api/mfa.tsx), damit beide
// Bereiche nach einer Änderung zusammen neu laden.
const MFA_QUERY_KEY = ["mfa", "list"]

const Admin2faProfilWidget = () => {
  const { data } = useQuery({
    queryKey: MFA_QUERY_KEY,
    queryFn: () => sdk.auth.mfa.list(),
  })
  if (!data) return null

  const faktor = data.mfa_factors.find((f) => f.status === "enabled")
  return faktor ? <NotfallCodes faktorId={faktor.id} /> : <Einrichten />
}

const Einrichten = () => (
  <Alert variant="warning">
    <Text size="small" weight="plus">
      Zwei-Faktor-Authentifizierung ist Pflicht
    </Text>
    <Text size="small">
      Bis sie eingerichtet ist, bleibt der Rest des Admins gesperrt. Im Bereich
      «Zwei-Faktor-Authentifizierung» auf «Aktivieren» klicken, den QR-Code mit Google Authenticator
      scannen, den Code eingeben und die Wiederherstellungscodes ausserhalb des Handys aufbewahren.
      Danach geht es normal weiter.
    </Text>
  </Alert>
)

const NotfallCodes = ({ faktorId }: { faktorId: string }) => {
  const prompt = usePrompt()
  const queryClient = useQueryClient()
  const [codes, setCodes] = useState<string[]>([])
  const [appCode, setAppCode] = useState("")
  const [notfallCode, setNotfallCode] = useState("")

  const erzeugen = useMutation({
    mutationFn: () => sdk.auth.mfa.generateRecoveryCodes({ method: "totp", code: appCode.trim() }),
    onSuccess: ({ recovery_codes }) => setCodes(recovery_codes),
    onSettled: () => setAppCode(""),
    onError: (e: Error) => toast.error(e.message),
  })

  const zuruecksetzen = useMutation({
    mutationFn: () =>
      sdk.auth.mfa.disable(faktorId, { method: "recovery_code", code: notfallCode.trim() }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: MFA_QUERY_KEY })
      toast.warning("Alte App entfernt. Jetzt gleich neu aktivieren.")
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const neueCodes = async () => {
    const ja = await prompt({
      title: "Neue Wiederherstellungscodes",
      description: "Die bisherigen Codes gelten danach nicht mehr.",
      confirmText: "Erzeugen",
      cancelText: "Abbrechen",
    })
    if (ja) erzeugen.mutate()
  }

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between gap-x-4 px-6 py-4">
        <div>
          <Heading level="h2">Wiederherstellungscodes</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Ersetzen den Code aus der App, wenn das Handy fehlt. Jeder gilt einmal. Neue gibt es mit
            einem frischen Code aus der App.
          </Text>
        </div>
        <div className="flex shrink-0 gap-x-2">
          <Input
            size="small"
            className="w-40"
            aria-label="Code aus der App"
            autoComplete="one-time-code"
            inputMode="numeric"
            placeholder="Code aus der App"
            value={appCode}
            onChange={(e) => setAppCode(e.target.value)}
          />
          <Button
            size="small"
            variant="secondary"
            className="shrink-0"
            disabled={!appCode.trim()}
            isLoading={erzeugen.isPending}
            onClick={neueCodes}
          >
            Neue Codes
          </Button>
        </div>
      </div>
      {codes.length > 0 && (
        <div className="flex flex-col gap-y-3 px-6 py-4">
          <Text size="small">
            Jetzt aufbewahren, sie werden nur dieses eine Mal angezeigt.{" "}
            <Copy content={codes.join("\n")} className="inline-flex align-middle" />
          </Text>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {codes.map((code) => (
              <Text key={code} size="small" className="font-mono">
                {code}
              </Text>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-col gap-y-3 px-6 py-4">
        <Text size="small">
          <strong>Neues Handy, altes weg?</strong> Alte App mit einem Wiederherstellungscode
          entfernen und danach sofort neu aktivieren. Wer sich vorher abmeldet, kommt nur noch über
          den Server wieder hinein.
        </Text>
        <div className="flex gap-x-2">
          <Input
            size="small"
            aria-label="Wiederherstellungscode"
            autoComplete="off"
            placeholder="Wiederherstellungscode"
            value={notfallCode}
            onChange={(e) => setNotfallCode(e.target.value)}
          />
          <Button
            size="small"
            variant="danger"
            disabled={!notfallCode.trim()}
            isLoading={zuruecksetzen.isPending}
            onClick={() => zuruecksetzen.mutate()}
          >
            Alte App entfernen
          </Button>
        </div>
      </div>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "profile.details.before",
})

export default Admin2faProfilWidget
