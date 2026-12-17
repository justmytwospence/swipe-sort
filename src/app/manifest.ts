import type { MetadataRoute } from "next";
import { THEME_COLORS } from "@/ui/appearance";

// Colours are the light palette (`--bg`); the installed app then follows the theme-color meta tag.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "SwipeSort",
    short_name: "SwipeSort",
    description: "Compare two at a time to rank books, movies, TV shows and your own lists.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: THEME_COLORS.light,
    theme_color: THEME_COLORS.light,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
