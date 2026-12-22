/**
 * Bricht ab, wenn eine Änderung ein Produktionspaket mit bekannter schwerer Lücke
 * hereinbringt. Lücken, die es vorher schon gab, zählt es nur auf: sonst würde ein
 * fremder Pull Request rot, weil gerade irgendwo eine Lücke veröffentlicht wurde.
 *
 *   node .github/pakete-pruefen.mjs <Ordner vorher> <Ordner nachher>
 */
import { spawnSync } from "node:child_process";

function luecken(ordner) {
  const { stdout } = spawnSync("npm audit --package-lock-only --omit=dev --json", {
    cwd: ordner,
    shell: true,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const { vulnerabilities, message } = JSON.parse(stdout);
  if (!vulnerabilities) throw new Error(`npm audit in ${ordner}: ${message}`);
  return new Map(
    Object.values(vulnerabilities)
      .flatMap((paket) => paket.via)
      .filter((l) => ["high", "critical"].includes(l.severity))
      .map((l) => [`${l.name} ${l.url}`, `${l.severity} ${l.name} ${l.range}: ${l.title} ${l.url}`]),
  );
}

const [vorher, nachher] = process.argv.slice(2).map(luecken);
const neu = [...nachher.keys()].filter((id) => !vorher.has(id));
console.log(`Schwere Lücken in Produktionspaketen: vorher ${vorher.size}, nachher ${nachher.size}`);
for (const [id, text] of nachher) console.log(`${neu.includes(id) ? "NEU  " : "alt  "}${text}`);
if (neu.length) process.exit(1);
