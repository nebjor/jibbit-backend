/**
 * Eigenes Passwort ändern, unten auf der Profilseite. Geprüft wird auf dem
 * Server (src/api/admin/passwort/route.ts). Siehe docs/admin-2fa.md.
 */
import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { Button, Container, Heading, Input, Label, Text, toast } from "@medusajs/ui"
import { useMutation, useQuery } from "@tanstack/react-query"
import { FormEvent, useState } from "react"

import { sdk } from "../lib/sdk"

const LEER = { aktuell: "", neu: "", wiederholt: "" }

const FELDER = [
  { name: "aktuell", label: "Aktuelles Passwort", autoComplete: "current-password" },
  { name: "neu", label: "Neues Passwort", autoComplete: "new-password" },
  { name: "wiederholt", label: "Neues Passwort wiederholen", autoComplete: "new-password" },
] as const

const AdminPasswortWidget = () => {
  const [eingabe, setEingabe] = useState(LEER)
  const [fehler, setFehler] = useState("")

  // Derselbe Schlüssel wie im Dashboard: Nach dem Einrichten der 2FA erscheint
  // der Abschnitt von selbst. Vorher lehnt der Server die Änderung ab.
  const { data } = useQuery({ queryKey: ["mfa", "list"], queryFn: () => sdk.auth.mfa.list() })

  const speichern = useMutation({
    mutationFn: () =>
      sdk.client.fetch("/admin/passwort", {
        method: "POST",
        body: { aktuelles_passwort: eingabe.aktuell, neues_passwort: eingabe.neu },
      }),
    onSuccess: () => {
      setEingabe(LEER)
      toast.success("Passwort geändert", {
        description: "Auf allen anderen Geräten bist du jetzt abgemeldet.",
      })
    },
    onError: (e: Error) => setFehler(e.message),
  })

  if (!data?.mfa_factors.some((f) => f.status === "enabled")) return null

  const absenden = (e: FormEvent) => {
    e.preventDefault()
    if (eingabe.neu !== eingabe.wiederholt) {
      setFehler("Die beiden neuen Passwörter stimmen nicht überein.")
      return
    }
    setFehler("")
    speichern.mutate()
  }

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Passwort ändern</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Mindestens 8 Zeichen. Die Zwei-Faktor-Authentifizierung bleibt, andere Geräte werden
          abgemeldet.
        </Text>
      </div>
      <form className="flex flex-col gap-y-3 px-6 py-4" onSubmit={absenden}>
        {FELDER.map(({ name, label, autoComplete }) => (
          <div key={name} className="flex flex-col gap-y-1">
            <Label size="small" weight="plus" htmlFor={`passwort-${name}`}>
              {label}
            </Label>
            <Input
              id={`passwort-${name}`}
              size="small"
              type="password"
              autoComplete={autoComplete}
              value={eingabe[name]}
              onChange={(e) => {
                setEingabe({ ...eingabe, [name]: e.target.value })
                setFehler("")
              }}
            />
          </div>
        ))}
        {fehler && (
          <Text size="small" className="text-ui-fg-error" role="alert">
            {fehler}
          </Text>
        )}
        <div className="flex justify-end">
          <Button
            size="small"
            type="submit"
            disabled={!eingabe.aktuell || !eingabe.neu || !eingabe.wiederholt}
            isLoading={speichern.isPending}
          >
            Passwort ändern
          </Button>
        </div>
      </form>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "profile.details.after",
})

export default AdminPasswortWidget
