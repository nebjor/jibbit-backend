#!/usr/bin/env node
/**
 * Rechnet Produktfotos in web-taugliche Varianten um, für import-product-images.ts. Ablauf:
 * docs/produktbilder.md
 *   node scripts/prepare-product-images.mjs "<Ordner mit den Originalfotos>"
 *   backend/media/produktbilder backend/media/product-images.json
 * sharp steht bewusst nur in der Wurzel, nicht in backend/package.json: Dort verlängerte es den Bau
 * des Images.
 * 1200 px: Das Hauptbild misst höchstens rund 620 CSS-Pixel, bei DPR 2 also 1240. Kleinere Fotos
 * werden nicht hochskaliert.
 * Qualität 82 und JPEG ohne Chroma-Unterabtastung, weil auf den Verpackungen feine farbige Schrift
 * steht.
 */

import { readFileSync, mkdirSync, writeFileSync, statSync, existsSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";

import sharp from "sharp";

const MAX_EDGE = 1200;
const QUALITY = 82;

const [srcDir, outDir, mapFile] = process.argv.slice(2);

if (!srcDir || !outDir || !mapFile) {
  console.error(
    "Aufruf: node scripts/prepare-product-images.mjs <quellordner> <zielordner> <mapping.json>",
  );
  process.exit(1);
}

const mapping = JSON.parse(readFileSync(resolve(mapFile), "utf8"));
const wanted = [...new Set(mapping.produkte.flatMap((p) => p.bilder))];

mkdirSync(resolve(outDir), { recursive: true });

const kb = (n) => `${(n / 1024).toFixed(1)} kB`;

let inTotal = 0;
let outTotal = 0;
const missing = [];

for (const file of wanted) {
  const src = resolve(srcDir, file);
  if (!existsSync(src)) {
    missing.push(file);
    continue;
  }

  const stem = basename(file, extname(file));
  const srcSize = statSync(src).size;
  inTotal += srcSize;

  // `rotate()` ohne Argument wendet die EXIF-Orientierung an; sonst stehen Telefonfotos teils auf
  // dem Kopf.
  const pipeline = () =>
    sharp(src)
      .rotate()
      .resize({
        width: MAX_EDGE,
        height: MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      });

  const webp = await pipeline().webp({ quality: QUALITY }).toBuffer();
  writeFileSync(join(resolve(outDir), `${stem}.webp`), webp);

  // Manche PNG haben einen Alphakanal, sind aber vollflächig deckend.
  const { isOpaque } = await sharp(src).stats();
  const fallbackExt = isOpaque ? "jpg" : "png";
  const fallback = isOpaque
    ? await pipeline()
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: QUALITY, mozjpeg: true, chromaSubsampling: "4:4:4" })
        .toBuffer()
    : await pipeline().png({ compressionLevel: 9 }).toBuffer();
  writeFileSync(join(resolve(outDir), `${stem}.${fallbackExt}`), fallback);

  outTotal += webp.length + fallback.length;

  const meta = await sharp(webp).metadata();
  console.log(
    `${file.padEnd(34)} ${String(srcSize).padStart(7)} B  ->  ` +
      `${meta.width}x${meta.height}  webp ${kb(webp.length).padStart(9)}  ` +
      `${fallbackExt} ${kb(fallback.length).padStart(9)}`,
  );
}

// import-product-images.ts braucht so nur einen Ordner als Argument.
writeFileSync(
  join(resolve(outDir), "..", basename(mapFile)),
  JSON.stringify(mapping, null, 2) + "\n",
);

console.log("");
console.log(`${wanted.length - missing.length} Vorlagen verarbeitet.`);
console.log(`Quellen ${kb(inTotal)}  ->  Varianten ${kb(outTotal)}`);
if (missing.length) {
  console.error(`FEHLEND im Quellordner: ${missing.join(", ")}`);
  process.exitCode = 1;
}
