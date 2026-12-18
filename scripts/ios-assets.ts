// Regenerates the iOS app icons and launch images from the web icon (src/app/icon.svg):
//   pnpm tsx scripts/ios-assets.ts
// The outputs are committed in ios/App/App/Assets.xcassets; rerun this after changing the icon.
import sharp from "sharp";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { THEME_COLORS } from "../src/ui/appearance";

const ASSETS = join(import.meta.dirname, "..", "ios", "App", "App", "Assets.xcassets");
const ACCENT = { light: "#244bea", dark: "#91afff" };

/** The two bars of src/app/icon.svg, on its 20-unit grid. */
const bars = (fill: string) => `<rect x="3" y="3" width="5" height="14" rx="1" fill="${fill}"/><rect x="11" y="7" width="5" height="10" rx="1" fill="${fill}"/>`;

/** iOS masks the corners itself, so the icon is full bleed and opaque. */
const icon = (extra = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="1024" height="1024"><rect width="20" height="20" fill="${THEME_COLORS.light}"/>${bars(ACCENT.light)}${extra}</svg>`;

/** The staging app's icon carries a band so it is never mistaken for the real one. */
const STAGING_BAND = `<rect y="14.6" width="20" height="5.4" fill="#e8590c"/><text x="10" y="18.45" text-anchor="middle" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-weight="700" font-size="3.1" letter-spacing="0.12" fill="#ffffff">STAGING</text>`;

/** Launch image: the bars, small and centred on the theme's page colour; Capacitor aspect-fills it. */
const splash = (mode: "light" | "dark") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" width="2732" height="2732"><rect width="160" height="160" fill="${THEME_COLORS[mode]}"/><g transform="translate(80 80) scale(1.7) translate(-9.5 -10)">${bars(ACCENT[mode])}</g></svg>`;

const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
const png = (svg: string, path: string) => sharp(Buffer.from(svg)).flatten().png().toFile(path);
const INFO = { author: "xcode", version: 1 };

async function appIcon(name: string, svg: string) {
  const dir = join(ASSETS, `${name}.appiconset`);
  mkdirSync(dir, { recursive: true });
  await png(svg, join(dir, "icon-1024.png"));
  json(join(dir, "Contents.json"), { images: [{ filename: "icon-1024.png", idiom: "universal", platform: "ios", size: "1024x1024" }], info: INFO });
}

async function main() {
  await appIcon("AppIcon", icon());
  await appIcon("AppIconStaging", icon(STAGING_BAND));

  const splashDir = join(ASSETS, "Splash.imageset");
  mkdirSync(splashDir, { recursive: true });
  await png(splash("light"), join(splashDir, "splash-light.png"));
  await png(splash("dark"), join(splashDir, "splash-dark.png"));
  json(join(splashDir, "Contents.json"), {
    images: [
      { filename: "splash-light.png", idiom: "universal" },
      { appearances: [{ appearance: "luminosity", value: "dark" }], filename: "splash-dark.png", idiom: "universal" },
    ],
    info: INFO,
  });

  // The web view's and launch screen's background, before the page paints.
  const rgb = (hex: string) => ({ red: `0x${hex.slice(1, 3)}`, green: `0x${hex.slice(3, 5)}`, blue: `0x${hex.slice(5, 7)}`, alpha: "1.000" });
  const colorDir = join(ASSETS, "LaunchBackground.colorset");
  mkdirSync(colorDir, { recursive: true });
  json(join(colorDir, "Contents.json"), {
    colors: [
      { color: { "color-space": "srgb", components: rgb(THEME_COLORS.light) }, idiom: "universal" },
      { appearances: [{ appearance: "luminosity", value: "dark" }], color: { "color-space": "srgb", components: rgb(THEME_COLORS.dark) }, idiom: "universal" },
    ],
    info: INFO,
  });
}

await main();
