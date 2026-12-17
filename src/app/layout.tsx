import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { themeBootstrap } from "@/ui/appearance";
import { ThemeProvider } from "@/ui/Theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "SwipeSort", template: "%s · SwipeSort" },
  description: "Compare two at a time to rank books, movies, TV shows and your own lists.",
  referrer: "no-referrer",
};

// No themeColor here: the theme bootstrap owns the one theme-color tag and keeps it in step.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The bootstrap sets data-theme and data-preference here before first paint.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
      </head>
      <body>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
