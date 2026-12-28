// Reading a feed address a user gave us: only public hosts, on every hop, at the address checked.
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchFeed, FEED_MAX_BYTES, isPublicAddress, type FeedNetwork } from "@/server/feed-fetch";
import { call, freshDb, seedAccount, sessionFor, testEnv } from "./support";

type Reply = { status?: number; headers?: Record<string, string>; body?: string | Buffer };
const PUBLIC = "93.184.215.14";
function net(replies: Record<string, Reply>, hosts: Record<string, string[]> = {}) {
  const opened: [string, string][] = [];
  const n: FeedNetwork = {
    resolve: async (host) => (hosts[host] ?? [PUBLIC]).map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
    open: async (url, address) => {
      opened.push([url.href, address.address]);
      const r = replies[url.href] ?? { status: 404 };
      return Object.assign(Readable.from([Buffer.from(r.body ?? "")]), { statusCode: r.status ?? 200, headers: r.headers ?? {} }) as unknown as IncomingMessage;
    },
  };
  return { n, opened };
}
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: { code: string; message: string }) => e);

describe("which addresses are public", () => {
  it("refuses private, local, shared, reserved and tunnelled ones", () => {
    for (const ip of ["10.1.2.3", "127.0.0.1", "0.0.0.0", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1", "198.18.0.1", "224.0.0.1", "255.255.255.255", "::1", "::", "fc00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:7f00:1::", "2001:db8::1", "2001::1", "ff02::1", "nonsense"]) expect([ip, isPublicAddress(ip)]).toEqual([ip, false]);
    for (const ip of [PUBLIC, "172.32.0.1", "100.128.0.1", "2606:4700::1111"]) expect([ip, isPublicAddress(ip)]).toEqual([ip, true]);
  });
});

describe("fetchFeed", () => {
  it("connects to the address it checked", async () => {
    const { n, opened } = net({ "https://blog.example/feed": { body: "<rss/>" } });
    expect(await fetchFeed("https://Blog.example/feed#x", n)).toEqual({ text: "<rss/>" });
    expect(opened).toEqual([["https://blog.example/feed", PUBLIC]]);
  });

  it("refuses a name with any private answer, a private literal, odd ports and private-looking addresses, without connecting", async () => {
    const { n, opened } = net({}, { "in.example": ["127.0.0.1"], "mixed.example": [PUBLIC, "10.0.0.1"], "gone.example": [] });
    for (const url of ["https://in.example/f", "https://mixed.example/f", "https://gone.example/f", "http://127.0.0.1/f", "http://[::1]/f", "http://2130706433/f", "https://blog.example:8443/f"]) expect((await refusal(fetchFeed(url, n)))?.code).toBe("feed_unreachable");
    for (const url of ["ftp://blog.example/f", "https://me:pw@blog.example/f", "not a url", "https://blog.example/f?token=abc"]) {
      const e = await refusal(fetchFeed(url, n));
      expect(e?.code).toBe("feed_refused");
      expect(e?.message).not.toContain("blog.example");
    }
    expect(opened).toEqual([]);
  });

  it("checks every redirect, up to three, and never steps down from https", async () => {
    const to = (location: string) => ({ status: 302, headers: { location } });
    const { n, opened } = net(
      { "https://a.example/": to("/b"), "https://a.example/b": to("https://c.example/"), "https://c.example/": to("https://d.example/"), "https://d.example/": { body: "ok" }, "https://x.example/": to("https://in.example/admin"), "https://y.example/": to("http://plain.example/"), "https://loop.example/": to("https://loop.example/"), "https://z.example/": to("file:///etc/passwd") },
      { "in.example": ["169.254.169.254"] },
    );
    expect((await fetchFeed("https://a.example/", n)).text).toBe("ok");
    for (const url of ["https://x.example/", "https://y.example/", "https://loop.example/", "https://z.example/"]) expect((await refusal(fetchFeed(url, n)))?.code).toBe("feed_unreachable");
    expect(opened.some(([url]) => /in\.example|plain\.example/.test(url))).toBe(false);
    expect(opened.filter(([url]) => url.includes("loop"))).toHaveLength(4);
  });

  it("limits the size, packed or not", async () => {
    const big = Buffer.alloc(FEED_MAX_BYTES + 1, 32);
    const { n } = net({ "https://a.example/": { body: big }, "https://b.example/": { body: gzipSync(big), headers: { "content-encoding": "gzip" } }, "https://c.example/": { body: gzipSync("<rss>é</rss>"), headers: { "content-encoding": "gzip" } }, "https://d.example/": { body: Buffer.from([0x3c, 0xe9, 0x3e]), headers: { "content-type": "text/xml; charset=iso-8859-1" } } });
    for (const url of ["https://a.example/", "https://b.example/"]) expect((await refusal(fetchFeed(url, n)))?.message).toBe("That feed is larger than 5 MB.");
    expect((await fetchFeed("https://c.example/", n)).text).toBe("<rss>é</rss>");
    expect((await fetchFeed("https://d.example/", n)).text).toBe("<é>");
  });

  it("really connects by address, and gives up in time", async () => {
    const server = createServer((req, res) => (req.url === "/slow" ? undefined : void res.end(`host ${req.headers.host}`)));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    try {
      const { port } = server.address() as AddressInfo;
      // The real connector, told to reach a name that doesn't resolve at the test server's address.
      const real = (await vi.importActual<typeof import("@/server/feed-fetch")>("@/server/feed-fetch")).network;
      const via: FeedNetwork = { resolve: async () => [{ address: PUBLIC, family: 4 }], open: (url, _a, signal) => real.open(new URL(`http://${url.hostname}:${port}${url.pathname}`), { address: "127.0.0.1", family: 4 }, signal) };
      expect((await fetchFeed("http://no-such-host.invalid/", via)).text).toBe(`host no-such-host.invalid:${port}`);
      expect((await refusal(fetchFeed("http://no-such-host.invalid/slow", via, 150)))?.code).toBe("feed_unreachable");
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe("POST /api/feeds", () => {
  let session: string;
  beforeEach(async () => {
    testEnv();
    const base = await freshDb();
    session = await sessionFor(base, await seedAccount(base));
  });

  it("needs a session, and says nothing about the address or logs it", async () => {
    const logs = ["log", "warn", "error", "info"].map((m) => vi.spyOn(console, m as "log").mockImplementation(() => {}));
    expect((await call("POST", "/api/feeds", { body: { url: "http://127.0.0.1/x" } })).status).toBe(401);
    const r = await call("POST", "/api/feeds", { session, body: { url: "http://127.0.0.1/secret-path" } });
    expect([r.status, r.body.error]).toEqual([422, "feed_unreachable"]);
    expect(JSON.stringify([r.body, logs.flatMap((l) => l.mock.calls)])).not.toMatch(/127\.0\.0\.1|secret-path/);
    vi.restoreAllMocks();
  });
});
