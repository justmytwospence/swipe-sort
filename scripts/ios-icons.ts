// Renders the iOS app icons from the web icon (src/app/icon.svg) as 1024px PNGs:
//   pnpm tsx scripts/ios-icons.ts <output directory>
// writes AppIcon.png (SwipeSort) and AppIconStaging.png (SwipeSort Staging, with an orange "STAGING"
// band so it is never mistaken for the real one). Rerun it after changing the icon or the theme colours.
import sharp from "sharp";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { THEME_COLORS } from "../src/ui/appearance";

const ACCENT = "#244bea";

/** The two bars of src/app/icon.svg, on its 20-unit grid. */
const bars = (fill: string) => `<rect x="3" y="3" width="5" height="14" rx="1" fill="${fill}"/><rect x="11" y="7" width="5" height="10" rx="1" fill="${fill}"/>`;

/** iOS masks the corners itself, so the icon is full bleed and opaque. */
const icon = (extra = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="1024" height="1024"><rect width="20" height="20" fill="${THEME_COLORS.light}"/>${bars(ACCENT)}${extra}</svg>`;

/** The staging app's band. */
const STAGING_BAND = `<rect y="14.6" width="20" height="5.4" fill="#e8590c"/><text x="10" y="18.45" text-anchor="middle" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-weight="700" font-size="3.1" letter-spacing="0.12" fill="#ffffff">STAGING</text>`;

const png = (svg: string, path: string) => sharp(Buffer.from(svg)).flatten().png().toFile(path);

async function main() {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: pnpm tsx scripts/ios-icons.ts <output directory>");
    process.exit(2);
  }
  const out = resolve(dir);
  mkdirSync(out, { recursive: true });
  await png(icon(), join(out, "AppIcon.png"));
  await png(icon(STAGING_BAND), join(out, "AppIconStaging.png"));
  console.log(`wrote AppIcon.png and AppIconStaging.png to ${out}`);
}

await main();
