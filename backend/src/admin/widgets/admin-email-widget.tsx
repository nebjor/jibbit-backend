/** Eigene Login-Adresse ändern, siehe docs/admin-email-aendern.md. */
import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { Button, Container, Heading, Input, Label, Text, toast } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type FormEvent, useState } from "react"
import { useNavigate } from "react-router-dom"

import { sdk } from "../lib/sdk"

const AdminEmailWidget = () => {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")

  // Derselbe Schlüssel wie im Dashboard und im 2FA-Widget.
  const { data } = useQuery({ queryKey: ["mfa", "list"], queryFn: () => sdk.auth.mfa.list() })

  const speichern = useMutation({
    mutationFn: () =>
      sdk.client.fetch<{ email: string }>("/admin/users/me/email", {
        method: "POST",
        body: { email, password },
      }),
    onSuccess: async ({ email }) => {
      // Der Server nimmt die Sitzung ohnehin nicht mehr an.
      await sdk.auth.logout().catch(() => undefined)
      queryClient.clear()
      navigate("/login", { replace: true })
      toast.success("E-Mail-Adresse geändert", { description: `Bitte neu anmelden mit ${email}.` })
    },
    onError: (e: Error) => {
      setPassword("")
      toast.error(e.message)
    },
  })

  // Vor der Einrichtung der 2FA ist die Route gesperrt.
  if (!data?.mfa_factors.some((f) => f.status === "enabled")) return null

  const absenden = (e: FormEvent) => {
    e.preventDefault()
    speichern.mutate()
  }

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">E-Mail-Adresse ändern</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Damit meldest du dich an. Passwort und 2FA bleiben, danach musst du dich überall neu
          anmelden.
        </Text>
      </div>
      <form onSubmit={absenden} className="flex flex-wrap items-end gap-3 px-6 py-4">
        <div className="flex min-w-48 flex-1 flex-col gap-y-1">
          <Label size="small" htmlFor="admin-email-neu">
            Neue Adresse
          </Label>
          <Input
            id="admin-email-neu"
            size="small"
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="flex min-w-48 flex-1 flex-col gap-y-1">
          <Label size="small" htmlFor="admin-email-passwort">
            Aktuelles Passwort
          </Label>
          <Input
            id="admin-email-passwort"
            size="small"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <Button
          size="small"
          variant="secondary"
          type="submit"
          disabled={!email.trim() || !password}
          isLoading={speichern.isPending}
        >
          Ändern
        </Button>
      </form>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "profile.details.after",
})

export default AdminEmailWidget
