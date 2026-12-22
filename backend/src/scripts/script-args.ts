/**
 * Argumente für `medusa exec` haben keine Bindestriche: Die CLI läuft mit yargs `.strict()` und
 * lehnt unbekannte Optionen wie `--dry-run` ab; was nach einem `--` steht, kommt nie im Skript an.
 *   npx medusa exec ./src/scripts/foo.ts schreiben datei.json round=0.05
 * Jedes schreibende Skript ist ohne `schreiben` ein Probelauf. Das Wort steht vorn: Bricht ein
 * Terminal den Befehl beim Einfügen um, gehen höchstens Optionen verloren, nie der Probelauf.
 * Unbekannte Argumente brechen ab, bevor etwas gelesen oder geschrieben wird.
 */

export const ARG_SCHREIBEN = "schreiben"
/** Ohne Wirkung, der Probelauf ist ohnehin der Normalfall. */
export const ARG_DRY_RUN = "dry-run"

export interface ScriptArgs {
  /** `round=0.05` -> value("round") === "0.05" */
  value(name: string): string | undefined
  /** `dry-run` -> flag("dry-run") === true */
  flag(name: string): boolean
  /** Erster Rest-Wert mit dieser Endung. */
  file(extension: string): string | undefined
  /** Alle Werte ohne `=`. */
  rest: string[]
  keys: string[]
}

export function parseScriptArgs(args: string[] = []): ScriptArgs {
  const values = new Map<string, string>()
  const rest: string[] = []
  const keys: string[] = []

  for (const raw of args) {
    const token = raw.startsWith("--") ? raw.slice(2) : raw
    const eq = token.indexOf("=")
    if (eq > 0) {
      keys.push(token.slice(0, eq))
      values.set(token.slice(0, eq), token.slice(eq + 1))
      continue
    }
    rest.push(token)
  }

  return {
    value: (name) => values.get(name),
    flag: (name) => rest.includes(name),
    file: (extension) => rest.find((r) => r.endsWith(extension)),
    rest,
    keys,
  }
}

/** Alles, was hier nicht steht, bricht den Lauf ab. */
export type ScriptArgSpec = {
  /** Erlaubte `key=value`-Argumente, z. B. ["extra", "round"] */
  values?: string[]
  /** Erlaubte blanke Wörter neben `schreiben` und `dry-run` */
  flags?: string[]
  /** Endung des einen Pfads, z. B. ".json". Ohne: kein Pfad erlaubt. */
  file?: string
}

/** Liefert die Fehlertexte. Streng, weil jedes still ignorierte Argument das Verhalten ändert. */
export function checkScriptArgs(opts: ScriptArgs, spec: ScriptArgSpec): string[] {
  const errors: string[] = []
  const knownValues = spec.values ?? []
  const knownFlags = [ARG_SCHREIBEN, ARG_DRY_RUN, ...(spec.flags ?? [])]

  const seen = new Set<string>()
  for (const key of opts.keys) {
    if (!knownValues.includes(key)) {
      errors.push(`Unbekanntes Argument «${key}=…»`)
    } else if (seen.has(key)) {
      errors.push(`Argument «${key}=» steht mehrfach da`)
    } else if (opts.value(key) === "") {
      errors.push(`Argument «${key}=» hat keinen Wert`)
    }
    seen.add(key)
  }

  let files = 0
  for (const word of opts.rest) {
    if (knownFlags.includes(word)) {
      continue
    }
    if (spec.file && word.endsWith(spec.file)) {
      files += 1
      if (files === 2) {
        errors.push(
          `Mehr als ein ${spec.file}-Pfad ohne «name=» davor — ` +
            `der zweite («${word}») würde nie gelesen`
        )
      }
      continue
    }
    errors.push(`Unbekanntes Argument «${word}»`)
  }

  if (opts.flag(ARG_SCHREIBEN) && opts.flag(ARG_DRY_RUN)) {
    errors.push(
      `«${ARG_SCHREIBEN}» und «${ARG_DRY_RUN}» widersprechen sich — eines weglassen`
    )
  }

  return errors
}

type ModeLogger = {
  info: (message: string) => void
  error: (message: string) => void
}

/**
 * Liefert `null`, wenn der Lauf abbrechen muss. Der Aufrufer kehrt dann zurück, bevor er eine Datei
 * liest oder die Datenbank fragt.
 */
export function resolveRunMode(
  opts: ScriptArgs,
  spec: ScriptArgSpec,
  logger: ModeLogger
): { dryRun: boolean } | null {
  const errors = checkScriptArgs(opts, spec)
  if (errors.length) {
    logger.error("ABBRUCH — Argumente nicht verstanden, nichts wurde geändert:")
    errors.forEach((e) => logger.error(`  ${e}`))
    const erlaubt = [
      ARG_SCHREIBEN,
      ARG_DRY_RUN,
      ...(spec.flags ?? []),
      ...(spec.values ?? []).map((v) => `${v}=…`),
      ...(spec.file ? [`<pfad>${spec.file}`] : []),
    ]
    logger.error(`  Erlaubt sind: ${erlaubt.join("  ")}`)
    return null
  }

  const dryRun = !opts.flag(ARG_SCHREIBEN)
  logger.info(
    dryRun
      ? `MODUS: PROBELAUF — es wird nichts geschrieben ` +
          `(zum Schreiben: Argument "${ARG_SCHREIBEN}")`
      : "MODUS: SCHREIBEN"
  )
  return { dryRun }
}

/** Schlusszeile eines Probelaufs: der Befehl, der genau diesen Lauf anwendet. */
export function applyHint(args: string[] = []): string {
  const others = args
    .map((a) => (a.startsWith("--") ? a.slice(2) : a))
    .filter((a) => a !== ARG_DRY_RUN && a !== ARG_SCHREIBEN)
  return (
    `Zum Anwenden denselben Befehl mit "${ARG_SCHREIBEN}" als erstem ` +
    `Argument nach dem Script-Pfad: ${[ARG_SCHREIBEN, ...others].join(" ")}`
  )
}
