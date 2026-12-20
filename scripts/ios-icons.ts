// Regenerate the web/PWA icons and the two foreground layers of the iOS Icon Composer bundle:
//   pnpm exec tsx scripts/ios-icons.ts
import sharp from "sharp";
import { writeFile } from "node:fs/promises";
import { MARK_BAR, MARK_DOT, MARK_ROWS } from "../src/ui/sortMark";

const cobalt = "#173aa8";
const dots = MARK_ROWS.map(({ y }) => `<circle cx="${MARK_DOT.x}" cy="${y}" r="${MARK_DOT.radius}" fill="#9aeeff"/>`).join("");
const rows = MARK_ROWS.map(({ y, width }) => `<rect x="${MARK_BAR.x}" y="${y - MARK_BAR.height / 2}" width="${width}" height="${MARK_BAR.height}" rx="${MARK_BAR.radius}" fill="#fcfbf4"/>`).join("");
const svg = (body: string, size: number) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">${body}</svg>\n`;
const icon = (radius = 0) => `<rect width="100" height="100" rx="${radius}" fill="${cobalt}"/>${dots}${rows}`;
const png = (body: string, size: number) => sharp(Buffer.from(svg(body, size))).png().toBuffer();

await Promise.all([
  writeFile("src/app/icon.svg", svg(icon(20), 100)),
  png(icon(), 180).then((buf) => writeFile("src/app/apple-icon.png", buf)),
  png(icon(20), 192).then((buf) => writeFile("public/icons/icon-192.png", buf)),
  png(icon(20), 512).then((buf) => writeFile("public/icons/icon-512.png", buf)),
  png(icon(), 512).then((buf) => writeFile("public/icons/maskable-512.png", buf)),
  writeFile("ios/SwipeSort/AppIcon.icon/Assets/ranks.svg", svg(dots, 1024)),
  writeFile("ios/SwipeSort/AppIcon.icon/Assets/rows.svg", svg(rows, 1024)),
]);

// ICO directory with three PNG images. The small sizes keep the mark legible in browser tabs.
const sizes = [16, 32, 48];
const images = await Promise.all(sizes.map((size) => png(icon(20), size)));
const directory = Buffer.alloc(6 + 16 * sizes.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
for (const [i, size] of sizes.entries()) {
  const entry = 6 + i * 16;
  directory[entry] = directory[entry + 1] = size;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(images[i].length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += images[i].length;
}
await writeFile("src/app/favicon.ico", Buffer.concat([directory, ...images]));
