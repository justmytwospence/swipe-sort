// A pile published as a starting point that other people rank for themselves: what anyone with the link
// can see, what its creator can change first, and what a guest's browser may send back when saving.
// ("Template" alone, in `templates.ts`, is a New pile preset.)

import { z } from "zod";
import { EntityKey, TierValue, UNITS } from "./types";

export const TEMPLATE_MIN_ENTRIES = 2;
export const TEMPLATE_MAX_ENTRIES = 500;
export const TEMPLATE_MAX_TEXT = 200;
export const TEMPLATE_MAX_INSTRUCTIONS = 600;
/** Choices a guest can make before saving; a saved pile has no limit. */
export const GUEST_MAX_ACTIONS = 5000;
/** 500 renamed items, or a guest's 5,000 choices, outgrow the ordinary body limit. */
export const TEMPLATE_MAX_BODY_BYTES = 1024 * 1024;

// ---------------------------------------------------------------------------
// Text

/** Control characters, text-direction overrides and half characters: nothing a label needs. */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]|\p{Cs}/gu;

export const plainLine = (s: string) => s.replace(/\s+/g, " ").replace(UNSAFE, "").trim();
/** Plain text that keeps its line breaks. */
export const plainText = (s: string) => s.split(/\r\n?|\n/).map(plainLine).join("\n").replace(/\n{3,}/g, "\n\n").trim();
/** One line of at most `max` characters, never ending in half of one. */
export const clip = (s: string, max = TEMPLATE_MAX_TEXT) => plainLine(s).slice(0, max).replace(/\p{Cs}$/u, "").trim();

const Line = (min: number, max: number) => z.string().max(4 * max).transform(plainLine).pipe(z.string().min(min).max(max));

// ---------------------------------------------------------------------------
// What the creator chooses

export const TemplateOptions = z
  .object({
    title: Line(1, 80),
    question: Line(3, 160),
    instructions: z.string().max(4 * TEMPLATE_MAX_INSTRUCTIONS).transform(plainText).pipe(z.string().max(TEMPLATE_MAX_INSTRUCTIONS)).default(""),
    /** Show the account's display name. */
    showCreator: z.boolean().default(false),
    /** Books only: list books that aren't public on Hardcover. */
    includeNonPublic: z.boolean().default(false),
    /** Labels changed for the template, by the pile's own item key. The pile keeps its own. */
    edits: z
      .record(EntityKey, z.object({ name: Line(0, TEMPLATE_MAX_TEXT).optional(), subtitle: Line(0, TEMPLATE_MAX_TEXT).optional() }).strict())
      .refine((e) => Object.keys(e).length <= 2 * TEMPLATE_MAX_ENTRIES)
      .default({}),
    removed: z.array(EntityKey).max(5000).default([]),
  })
  .strict();
export type TemplateOptions = z.infer<typeof TemplateOptions>;

// ---------------------------------------------------------------------------
// What anyone with the link sees

const EntryId = z.string().regex(/^[A-Za-z0-9_-]{12}$/);

/** The public payload, and all of it. `art` is an opaque image id, never an address. */
export const PileTemplate = z
  .object({
    title: z.string().min(1).max(80),
    question: z.string().min(3).max(160),
    instructions: z.string().max(TEMPLATE_MAX_INSTRUCTIONS).nullable(),
    unit: z.enum(UNITS),
    creator: z.string().max(60).nullable(),
    entries: z
      .array(z.object({ id: EntryId, name: z.string().min(1).max(TEMPLATE_MAX_TEXT), subtitle: z.string().max(TEMPLATE_MAX_TEXT), art: z.string().regex(/^[A-Za-z0-9_-]{32}$/).nullable() }).strict())
      .min(TEMPLATE_MIN_ENTRIES)
      .max(TEMPLATE_MAX_ENTRIES),
  })
  .strict();
export type PileTemplate = z.infer<typeof PileTemplate>;
export type TemplateEntry = PileTemplate["entries"][number];

/** What a creator should look at before publishing: an item with no name, or one that reads like another. */
export function labelProblems(entries: { key: string; name: string; subtitle: string }[]): Map<string, "missing" | "duplicate"> {
  const out = new Map<string, "missing" | "duplicate">();
  const seen = new Map<string, string>();
  for (const e of entries) {
    if (!e.name.trim()) {
      out.set(e.key, "missing");
      continue;
    }
    const label = `${e.name}\n${e.subtitle}`.toLowerCase();
    const first = seen.get(label);
    if (first == null) seen.set(label, e.key);
    else out.set(first, "duplicate").set(e.key, "duplicate");
  }
  return out;
}

// ---------------------------------------------------------------------------
// What a guest did

const Keys = z.array(EntryId).min(1).max(TEMPLATE_MAX_ENTRIES);

/** `Action` as a guest can make it: about entry ids, and without placing by hand. */
export const GuestAction = z.discriminatedUnion("t", [
  z.object({ t: z.literal("judge"), a: EntryId, b: EntryId, r: z.enum(["a", "b", "tie"]) }).strict(),
  z.object({ t: z.literal("skip"), a: EntryId, b: EntryId }).strict(),
  z.object({ t: z.literal("skipSide"), key: EntryId, other: EntryId }).strict(),
  z.object({ t: z.literal("exclude"), keys: Keys }).strict(),
  z.object({ t: z.literal("restore"), keys: Keys }).strict(),
  z.object({ t: z.literal("tier"), keys: Keys, tier: TierValue.nullable(), before: EntryId.nullable().default(null) }).strict(),
  /** `ref` is the 1-based position of the action it cancels. */
  z.object({ t: z.literal("undo"), ref: z.number().int().min(1) }).strict(),
]);
export type GuestAction = z.infer<typeof GuestAction>;

export const ClaimRequest = z
  .object({
    /** Made by the browser; repeating a claim returns the same pile. */
    claimId: z.string().uuid(),
    version: z.number().int().min(1),
    actions: z.array(GuestAction).max(GUEST_MAX_ACTIONS),
    /** You already saved this version and want this ranking as a pile of its own too. */
    another: z.boolean().optional(),
  })
  .strict();
export type ClaimRequest = z.infer<typeof ClaimRequest>;

/**
 * Whether these actions could have happened in this order over these items: the checks a signed-in
 * pile gets one action at a time (`server/actions.ts`), over the whole log.
 */
export function guestActionsValid(actions: GuestAction[], ids: ReadonlySet<string>): boolean {
  const excluded = new Set<string>();
  /** What can still be undone, newest last, with the items each one excluded or restored. */
  const stack: { seq: number; flipped: string[] }[] = [];
  const flip = (keys: string[]) => keys.forEach((k) => excluded.delete(k) || excluded.add(k));
  const active = (k: string) => ids.has(k) && !excluded.has(k);
  const pair = (a: string, b: string) => a !== b && active(a) && active(b);
  const all = (keys: string[], ok: (k: string) => boolean) => new Set(keys).size === keys.length && keys.every(ok);
  for (const [i, a] of actions.entries()) {
    if (a.t === "undo") {
      const last = stack.pop();
      if (last?.seq !== a.ref) return false;
      flip(last.flipped);
      continue;
    }
    const ok =
      a.t === "judge" || a.t === "skip" ? pair(a.a, a.b)
      : a.t === "skipSide" ? pair(a.key, a.other)
      : a.t === "exclude" ? all(a.keys, active)
      : a.t === "restore" ? all(a.keys, (k) => excluded.has(k))
      : all(a.keys, active) && (a.before == null || ids.has(a.before));
    if (!ok) return false;
    const flipped = a.t === "exclude" || a.t === "restore" ? a.keys : [];
    flip(flipped);
    stack.push({ seq: i + 1, flipped });
  }
  return true;
}
