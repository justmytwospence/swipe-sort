import "server-only";
// Read one public feed for a signed-in reader, who gets its text back; nothing is stored or logged.
// The address comes from a user, so it must never reach anything private: every hop is resolved here,
// checked, and connected to at exactly the address that was checked.

import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { canonicalFeedUrl, feedAddressProblem, withoutProse } from "@/domain/feed";
import { HttpError } from "./http";

/** Long-running podcasts carry megabytes of show notes, dropped before the answer is sent. */
export const FEED_MAX_BYTES = 20 * 1024 * 1024;
/** Vercel refuses a longer answer (4.5 MB). */
export const FEED_MAX_ANSWER = 4 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 10_000;

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, bits, "ipv4");
// Tunnels into other networks, and documentation, within the global range.
for (const [net, bits] of [["2001::", 32], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) blocked.addSubnet(net, bits, "ipv6");
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");

/** Whether an address is on the public internet: anything not known to be is refused. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, "ipv4");
  return family === 6 && global6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
}

export type FeedNetwork = {
  resolve(host: string): Promise<{ address: string; family: number }[]>;
  /** Connect to `address` and to nothing else, whatever the host name says by then. */
  open(url: URL, address: { address: string; family: number }, signal: AbortSignal, headers?: Record<string, string>): Promise<IncomingMessage>;
};

/** What a feed's host said about the copy you have, and the exact address it said it at. */
export type FeedValidators = { etag?: string; lastModified?: string; url?: string };
export type FetchedFeed = ({ text: string; notModified?: undefined } & FeedValidators) | { notModified: true; text?: undefined };
/** A header value worth repeating: short, printable, on one line. */
export const VALIDATOR = /^[\x20-\x7e\xa0-\xff]{1,200}$/;
const validator = (v: string | undefined) => (v && VALIDATOR.test(v) ? v : undefined);

export const network: FeedNetwork = {
  resolve: (host) => dnsLookup(host, { all: true, verbatim: true }),
  open: (url, address, signal, headers) =>
    new Promise((resolve, reject) => {
      const send = url.protocol === "https:" ? httpsRequest : httpRequest;
      const req = send(
        url,
        {
          signal,
          agent: false,
          headers: { "User-Agent": "SwipeSort feed reader", Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1", "Accept-Encoding": "gzip, deflate, br", ...headers },
          lookup: (_host, options, done) => (options.all ? (done as unknown as (e: null, a: typeof address[]) => void)(null, [address]) : done(null, address.address, address.family)),
        },
        resolve,
      );
      req.on("error", reject);
      req.end();
    }),
};

// One message for every way a host can be unreachable, so this can't be used to look around.
const unreachable = () => new HttpError(422, "feed_unreachable", "That feed couldn't be read. Check its address, or save the feed and choose the file.");
const refused = (message: string) => new HttpError(422, "feed_refused", message);

async function publicAddress(url: URL, net: FeedNetwork) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await net.resolve(host).catch(() => []);
  // Every answer has to be public, not just the first: a mix is how a name is pointed inside.
  if (!found.length || !found.every((a) => isPublicAddress(a.address))) throw unreachable();
  return found[0];
}

async function readBody(res: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > FEED_MAX_BYTES) throw tooLarge();
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  const encoding = (res.headers["content-encoding"] ?? "").trim().toLowerCase();
  if (!encoding || encoding === "identity") return body;
  const unpack = encoding === "gzip" || encoding === "x-gzip" ? gunzipSync : encoding === "deflate" ? inflateSync : encoding === "br" ? brotliDecompressSync : null;
  if (!unpack) throw unreachable();
  try {
    return unpack(body, { maxOutputLength: FEED_MAX_BYTES });
  } catch (e) {
    throw (e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? tooLarge() : unreachable();
  }
}
const tooLarge = () => refused("That feed is too large to read here.");

function decode(body: Buffer, type: string): string {
  const named = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /^\s*<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(body.subarray(0, 200).toString("latin1"))?.[1] ?? "utf-8";
  try {
    return new TextDecoder(named).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}

/**
 * The text of a public feed, or that it hasn't changed since the copy `since` describes. Validators go
 * only to the address that gave them, so `url` says which when a redirect led away from the one asked for.
 */
export async function fetchFeed(raw: string, since: FeedValidators | null = null, net: FeedNetwork = network, timeout = TIMEOUT_MS): Promise<FetchedFeed> {
  const start = canonicalFeedUrl(raw);
  const problem = feedAddressProblem(raw);
  if (!start || problem) throw refused(problem!);
  const known = since && canonicalFeedUrl(since.url ?? start);
  const [etag, modified] = [validator(since?.etag), validator(since?.lastModified)];
  const conditions = { ...(etag ? { "If-None-Match": etag } : {}), ...(modified ? { "If-Modified-Since": modified } : {}) };
  const signal = AbortSignal.timeout(timeout);
  try {
    let url = new URL(start);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (url.port) throw unreachable();
      const asked = url.href === known && !!(etag || modified);
      const res = await net.open(url, await publicAddress(url, net), signal, asked ? conditions : {});
      const status = res.statusCode ?? 0;
      if (status === 304) {
        res.destroy();
        if (asked) return { notModified: true };
        throw unreachable();
      }
      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy();
        const next = canonicalFeedUrl(new URL(res.headers.location, url).href);
        if (!next) throw unreachable();
        // Never from https down to http, where anyone on the way could answer.
        if (url.protocol === "https:" && next.startsWith("http:")) throw unreachable();
        const odd = feedAddressProblem(next);
        if (odd) throw refused(odd);
        url = new URL(next);
        continue;
      }
      if (status !== 200) {
        res.destroy();
        throw unreachable();
      }
      if (Number(res.headers["content-length"] ?? 0) > FEED_MAX_BYTES) {
        res.destroy();
        throw tooLarge();
      }
      const text = withoutProse(decode(await readBody(res), res.headers["content-type"] ?? ""));
      if (Buffer.byteLength(JSON.stringify(text)) > FEED_MAX_ANSWER) throw tooLarge();
      return { text, etag: validator(res.headers.etag), lastModified: validator(res.headers["last-modified"]), ...(url.href === start ? {} : { url: url.href }) };
    }
    throw unreachable();
  } catch (e) {
    throw e instanceof HttpError ? e : unreachable();
  }
}
