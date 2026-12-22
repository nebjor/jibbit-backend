/**
 * zahls.ch, nachgespielt im Arbeitsspeicher. Ersetzt `fetch` für den ganzen
 * Prozess: Das Plugin hat die Adresse api.zahls.ch fest eingebaut. Alles, was
 * weder zahls.ch noch diese Maschine ist, bricht ab, damit ein Test nie nach
 * aussen telefoniert.
 */
import { createHmac } from "node:crypto"

export const TEST_ZUGANG = {
  ZAHLS_INSTANCE: "integrationstest",
  ZAHLS_API_KEY: "kein-echter-schluessel",
  ZAHLS_WEBHOOK_SECRET: "kein-echtes-geheimnis",
}

type Gateway = {
  id: number
  hash: string
  link: string
  status: string
  /** Rappen, wie bei zahls.ch */
  amount: number
  currency: string
  referenceId: string
  invoices: { transactions: { id: number; status: string; amount: number }[] }[]
}

export class NachgespieltesZahls {
  readonly gateways = new Map<string, Gateway>()
  /** Aufrufe, die Geld bewegen würden, z. B. «POST Transaction/12/refund/». */
  readonly geldbewegungen: string[] = []
  private lfd = 1000
  private echtesFetch = globalThis.fetch

  start() {
    globalThis.fetch = (async (input: any, init: any = {}) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url)
      if (["localhost", "127.0.0.1"].includes(url.hostname)) return this.echtesFetch(input, init)
      if (url.hostname !== "api.zahls.ch") {
        throw new Error(`Unerwarteter Aufruf nach aussen: ${url.host}`)
      }
      return this.antwort(url, init)
    }) as typeof fetch
  }

  stop() {
    globalThis.fetch = this.echtesFetch
  }

  gateway(id: string): Gateway {
    const gateway = this.gateways.get(id)
    if (!gateway) throw new Error(`Kein Gateway ${id}`)
    return gateway
  }

  /** Die Kundin beendet die Bezahlseite; liefert die Meldung, die zahls.ch dazu schickt. */
  beende(id: string, status: string, bezahlt = this.gateway(id).amount) {
    const gateway = this.gateway(id)
    const transaktion = { id: ++this.lfd, status, amount: bezahlt }
    gateway.status = status
    gateway.invoices = [{ transactions: [transaktion] }]
    return this.meldung(gateway, transaktion)
  }

  /** Meldung ohne dass bei zahls.ch etwas passiert ist (Fälschung). */
  erfundeneMeldung(id: string, status: string) {
    const gateway = this.gateway(id)
    return this.meldung(gateway, { id: ++this.lfd, status, amount: gateway.amount })
  }

  private meldung(gateway: Gateway, transaktion: { id: number; status: string; amount: number }) {
    return JSON.stringify({
      transaction: {
        ...transaktion,
        referenceId: gateway.referenceId,
        invoice: { currency: gateway.currency, referenceId: gateway.referenceId },
      },
    })
  }

  private antwort(url: URL, init: { method?: string; headers?: any; body?: string }): Response {
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

    if (
      init.headers?.["X-API-KEY"] !== TEST_ZUGANG.ZAHLS_API_KEY ||
      url.searchParams.get("instance") !== TEST_ZUGANG.ZAHLS_INSTANCE
    ) {
      return json(403, { status: "error", message: "Falscher Zugang" })
    }

    const pfad = url.pathname.replace("/v1.0/", "")
    const methode = init.method ?? "GET"
    if (methode === "POST" && pfad === "Gateway/") {
      const { amount, currency, referenceId } = JSON.parse(init.body!)
      const id = ++this.lfd
      const gateway: Gateway = {
        id,
        hash: `hash${id}`,
        link: `https://integrationstest.zahls.ch/?payment=hash${id}`,
        status: "waiting",
        amount,
        currency,
        referenceId,
        invoices: [],
      }
      this.gateways.set(String(id), gateway)
      return json(200, { status: "success", data: [gateway] })
    }

    const id = /^Gateway\/(\d+)\/$/.exec(pfad)?.[1]
    if (id && methode === "GET" && this.gateways.has(id)) {
      return json(200, { status: "success", data: [this.gateways.get(id)] })
    }
    if (id && methode === "DELETE" && this.gateways.delete(id)) {
      return json(200, { status: "success", data: [] })
    }
    if (pfad.startsWith("Transaction/") && methode === "POST") {
      this.geldbewegungen.push(`${methode} ${pfad}`)
    }
    return json(404, { status: "error", message: `Nicht nachgespielt: ${methode} ${pfad}` })
  }
}

export function signiere(body: string, geheimnis = TEST_ZUGANG.ZAHLS_WEBHOOK_SECRET): string {
  return createHmac("sha256", geheimnis).update(body, "utf8").digest("hex")
}
