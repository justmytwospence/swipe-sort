import "server-only";
// A route's outline as a cover: its shape and its name, drawn on the way out and never stored. A PNG,
// so the app can show it too.

import { ImageResponse } from "next/og";
import { OUTLINE_SIZE, type ItemDetails } from "@/domain/itemDetails";

const [W, H] = [400, 600];
const PAD = 48;
/** What the renderer's own font has. For anything else it would ask a font service, telling it about the title. */
const DRAWABLE = /^[\u0020-\u00ff\u2013\u2014\u2018\u2019\u201c\u201d]*$/;

export const drawnTitle = (title: string) => (DRAWABLE.test(title) ? (title.length > 70 ? `${title.slice(0, 68).trimEnd()}...` : title) : "");

export async function outlineArt(title: string, outline: NonNullable<ItemDetails["outline"]>): Promise<Response> {
  const size = W - 2 * PAD;
  const drawn = new ImageResponse(
    (
      <div style={{ width: W, height: H, display: "flex", flexDirection: "column", padding: PAD, background: "#1d3b34", color: "#f4f1e8" }}>
        <div style={{ display: "flex", height: H - 2 * PAD - size, fontSize: 40, lineHeight: 1.2, overflow: "hidden" }}>{drawnTitle(title)}</div>
        <svg width={size} height={size} viewBox={`-2 -2 ${OUTLINE_SIZE + 4} ${OUTLINE_SIZE + 4}`}>
          {outline.map((line, i) => (
            <path key={i} d={line.map((n, j) => `${j % 2 ? "" : j ? "L" : "M"}${n}`).join(" ")} fill="none" stroke="#f0c36a" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </svg>
      </div>
    ),
    { width: W, height: H },
  );
  const body = await drawn.arrayBuffer();
  return new Response(body, {
    headers: {
      "Content-Type": "image/png",
      "Content-Length": String(body.byteLength),
      "Cache-Control": "private, max-age=2592000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
