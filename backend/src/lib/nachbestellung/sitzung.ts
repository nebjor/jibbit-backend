/**
 * Eine HTTP-Sitzung bei EINEM Lieferanten-Shop: Cookies merken, Weiterleitungen
 * selbst verfolgen (damit die Cookies jedes Zwischenschritts ankommen),
 * Zeitlimit je Anfrage.
 *
 * Bewusst klein gehalten: ein Shop, ein Host — Cookies werden nur nach Namen
 * gemerkt, Domain/Path-Regeln braucht es dafür nicht. Weiterleitungen auf
 * einen FREMDEN Host werden nicht verfolgt (die Sitzungs-Cookies dürfen den
 * Lieferanten nie verlassen).
 */

export type FetchFn = typeof fetch

export type Antwort = {
  status: number
  /** Adresse nach allen Weiterleitungen. */
  url: string
  text: string
}

/** Ehrliche Kennung: der Lieferant soll sehen, wer da bestellt. */
export const USER_AGENT = "jibbit-nachbestellung/1.0 (+https://jibbit.ch)"

const ZEITLIMIT_MS = 30_000
const MAX_WEITERLEITUNGEN = 6

export class Sitzung {
  private readonly cookies = new Map<string, string>()
  private readonly basis: URL

  constructor(
    basisUrl: string,
    private readonly fetchFn: FetchFn = fetch
  ) {
    this.basis = new URL(basisUrl)
  }

  /** Nur für Tests und Fehlersuche — nie loggen (Sitzungs-Cookie!). */
  hatCookie(name: string): boolean {
    return this.cookies.has(name)
  }

  async get(pfad: string): Promise<Antwort> {
    return this.anfrage("GET", pfad)
  }

  /** Formular absenden (application/x-www-form-urlencoded). */
  async post(pfad: string, felder: [string, string][]): Promise<Antwort> {
    const body = new URLSearchParams(felder).toString()
    return this.anfrage("POST", pfad, body, {
      "content-type": "application/x-www-form-urlencoded",
    })
  }

  async json<T>(pfad: string, daten: unknown, header: Record<string, string> = {}): Promise<T> {
    const a = await this.anfrage("POST", pfad, JSON.stringify(daten), {
      "content-type": "application/json",
      accept: "application/json",
      ...header,
    })
    try {
      return JSON.parse(a.text) as T
    } catch {
      throw new Error(`Antwort von ${this.basis.host} ist kein JSON (HTTP ${a.status})`)
    }
  }

  private async anfrage(
    methode: "GET" | "POST",
    pfad: string,
    body?: string,
    header: Record<string, string> = {}
  ): Promise<Antwort> {
    let url = new URL(pfad, this.basis)
    let aktuelleMethode = methode
    let aktuellerBody = body

    for (let i = 0; i <= MAX_WEITERLEITUNGEN; i++) {
      if (url.host !== this.basis.host) {
        throw new Error(
          `${this.basis.host} leitet auf einen fremden Host weiter (${url.host}) — abgebrochen`
        )
      }
      const res = await this.fetchFn(url, {
        method: aktuelleMethode,
        body: aktuellerBody,
        redirect: "manual",
        signal: AbortSignal.timeout(ZEITLIMIT_MS),
        headers: {
          "user-agent": USER_AGENT,
          "accept-language": "de-CH,de;q=0.9",
          ...(this.cookies.size ? { cookie: this.cookieHeader() } : {}),
          ...(aktuellerBody !== undefined ? header : { accept: header.accept ?? "text/html" }),
        },
      })
      this.merkeCookies(res)

      const ziel = res.headers.get("location")
      if (res.status >= 300 && res.status < 400 && ziel) {
        url = new URL(ziel, url)
        // 301/302/303 nach POST werden wie im Browser zu GET ohne Body.
        if (res.status !== 307 && res.status !== 308) {
          aktuelleMethode = "GET"
          aktuellerBody = undefined
        }
        continue
      }
      return { status: res.status, url: url.toString(), text: await res.text() }
    }
    throw new Error(`${this.basis.host}: zu viele Weiterleitungen`)
  }

  private cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ")
  }

  private merkeCookies(res: Response) {
    const liste =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : (res.headers.get("set-cookie") ?? "").split(/,(?=\s*[^;,=\s]+=)/)
    for (const zeile of liste) {
      const [paar, ...attribute] = zeile.split(";")
      const gleich = paar.indexOf("=")
      if (gleich <= 0) {
        continue
      }
      const name = paar.slice(0, gleich).trim()
      const wert = paar.slice(gleich + 1).trim()
      const abgelaufen = attribute.some((a) => /^\s*max-age=0\s*$/i.test(a))
      if (!wert || wert === "deleted" || abgelaufen) {
        this.cookies.delete(name)
      } else {
        this.cookies.set(name, wert)
      }
    }
  }
}

// ─── HTML-Helfer (bewusst ohne Parser-Bibliothek) ─────────────────
//
// Gelesen werden nur wenige, stabile Stellen der Shop-Seiten (Formular-
// Adressen, versteckte Felder, schema.org-Microdata). Findet ein Helfer sie
// nicht, liefert er null — der Adapter bricht dann mit einer klaren Meldung
// ab, statt zu raten.

export function htmlText(html: string): string {
  return entities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim()
}

export function entities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&euro;/g, "€")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&")
}

/** Wert eines Attributs in einem einzelnen Tag (`<input … name="x" …>`). */
export function attribut(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"))
  return m ? entities(m[2] ?? m[3] ?? "") : null
}

/** Das <form>-Element (inkl. Inhalt), dessen action mit `actionPraefix` beginnt. */
export function formular(html: string, actionPraefix: string): string | null {
  const re = /<form\b[^>]*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const action = attribut(m[0], "action")
    if (action !== null && pfadVon(action).startsWith(actionPraefix)) {
      const ende = html.indexOf("</form>", m.index)
      return html.slice(m.index, ende === -1 ? undefined : ende + 7)
    }
  }
  return null
}

/** Alle action-Adressen von Formularen, deren Pfad mit `praefix` beginnt. */
export function formularAdressen(html: string, praefix: string): string[] {
  const adressen: string[] = []
  for (const m of html.matchAll(/<form\b[^>]*>/gi)) {
    const action = attribut(m[0], "action")
    if (action !== null && pfadVon(action).startsWith(praefix)) {
      adressen.push(pfadVon(action))
    }
  }
  return adressen
}

export function pfadVon(adresse: string): string {
  try {
    return new URL(adresse, "http://x").pathname
  } catch {
    return adresse
  }
}

/** schema.org-Microdata: `<meta itemprop="price" content="4.45">` u.ä. */
export function itemprop(html: string, name: string): string | null {
  for (const m of html.matchAll(/<(meta|link)\b[^>]*>/gi)) {
    if (attribut(m[0], "itemprop") === name) {
      return attribut(m[0], "content") ?? attribut(m[0], "href")
    }
  }
  return null
}

/**
 * Geldbetrag aus Shop-Text lesen: «1.234,56 €», «€ 4,45», «89.00», «1'234.50».
 * Nimmt die LETZTE Zahl im Text (Beschriftungen stehen davor). null, wenn
 * keine Zahl darin vorkommt.
 */
export function betrag(text: string | null | undefined): number | null {
  if (!text) {
    return null
  }
  const treffer = [...text.matchAll(/-?\d[\d.'’ ]*(?:,\d{1,2}|\.\d{1,2})?(?!\d)/g)]
  if (!treffer.length) {
    return null
  }
  let s = treffer[treffer.length - 1][0].replace(/['’ ]/g, "").trim()
  if (/,\d{1,2}$/.test(s)) {
    s = s.replace(/\./g, "").replace(",", ".")
  } else if (/\.\d{3}$/.test(s) && !/\.\d{1,2}$/.test(s)) {
    s = s.replace(/\./g, "")
  }
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}
