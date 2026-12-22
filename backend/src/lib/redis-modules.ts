/**
 * Ohne diese Einträge laufen Event-Bus, Workflow-Engine und Locking im Arbeitsspeicher, und
 * wartende Ereignisse (Bestellmails) gehen beim Neustart verloren. `projectConfig.redisUrl` bedient
 * nur die Sessions.
 * Ohne `REDIS_URL` (lokal, Tests, `medusa build`) bleibt es bei den Standardmodulen. Betrieb:
 * docs/redis.md
 */

export const REDIS_EVENT_BUS = "@medusajs/medusa/event-bus-redis"
export const REDIS_WORKFLOW_ENGINE = "@medusajs/medusa/workflow-engine-redis"
export const LOCKING_MODULE = "@medusajs/medusa/locking"
export const REDIS_LOCKING_PROVIDER = "@medusajs/medusa/locking-redis"

/**
 * BullMQ räumt fehlgeschlagene Jobs nie von sich aus weg; mit `noeviction` liefe Redis irgendwann
 * voll.
 */
export const FAILED_EVENT_MAX_AGE_SECONDS = 7 * 24 * 60 * 60
export const FAILED_EVENT_MAX_COUNT = 500

type Env = Record<string, string | undefined>

export type RedisModuleEintrag = {
  resolve: string
  options: Record<string, unknown>
}

/** `REDIS_URL=` in der .env zählt als «kein Redis». */
export function redisUrlAusEnv(env: Env): string | undefined {
  const url = env.REDIS_URL?.trim()
  return url ? url : undefined
}

export function buildRedisModules(env: Env): RedisModuleEintrag[] {
  const redisUrl = redisUrlAusEnv(env)
  if (!redisUrl) {
    return []
  }

  return [
    {
      resolve: REDIS_EVENT_BUS,
      options: {
        redisUrl,
        jobOptions: {
          // Nicht lockern: Die Nutzdaten von `auth.password_reset` enthalten das Reset-Token. Ein
          // aufbewahrter Job wäre ein Zugang zum Konto.
          removeOnComplete: true,
          removeOnFail: {
            age: FAILED_EVENT_MAX_AGE_SECONDS,
            count: FAILED_EVENT_MAX_COUNT,
          },
          // Bewusst kein `attempts`: Die Mail-Subscriber werfen nie (src/lib/notify.ts). Wer das
          // ändert, muss zuerst jeden Subscriber gegen Doppelversand absichern.
        },
      },
    },
    {
      resolve: REDIS_WORKFLOW_ENGINE,
      options: {
        // `url` ist veraltet und schreibt bei jedem Start eine Warnung ins Log.
        redis: { redisUrl },
      },
    },
    {
      resolve: LOCKING_MODULE,
      options: {
        providers: [
          {
            resolve: REDIS_LOCKING_PROVIDER,
            id: "locking-redis",
            // Ohne `is_default` bliebe "in-memory" der Standard.
            is_default: true,
            options: { redisUrl },
          },
        ],
      },
    },
  ]
}
