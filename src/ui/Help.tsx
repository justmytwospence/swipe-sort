"use client";
import type { UiCopy } from "./copy";
import { Dialog } from "./primitives";

/** While comparing. */
const playing = (c: UiCopy): [string, string][] => [
  ["← / →", `Pick the left or right ${c.singular} (or swipe toward it)`],
  ["⇧← / ⇧→", `Skip one side this session (haven't ${c.finished} it)`],
  ["Space", "Skip this pair"],
  ["=", "Tie"],
  ["Z", "Undo"],
  ["I", "Details about the pair"],
  ["E then ← / →", `Exclude ${c.aOne} from this pile`],
];

const elsewhere = (c: UiCopy): [string, string][] => [
  ["S A B C D F", `Quick tier: place the ${c.singular}. Suggested: assign and advance.`],
  ["← / → (Suggested)", "Previous / next item"],
  ["Enter (Suggested)", "Use suggestion and advance"],
  ["C", "Continue ranking outside Suggested tiers"],
  ["1 2 3 4", "Ranking, Tiers, Insights, Excluded"],
  ["/", "Search this pile"],
  ["⌘K / Ctrl K", "Command palette"],
  ["Esc", "Back / close / clear selection"],
];

/** `playOnly` where comparing is all there is: a template, before it is saved. */
export function Help({ open, onClose, copy, playOnly }: { open: boolean; onClose: () => void; copy: UiCopy; playOnly?: boolean }) {
  const SHORTCUTS = [...playing(copy), ...(playOnly ? [] : elsewhere(copy))];
  return (
    <Dialog open={open} onClose={onClose} label="Keyboard shortcuts">
      <h2>Shortcuts</h2>
      <dl className="shortcuts">
        {SHORTCUTS.map(([k, d]) => (
          <div key={k}>
            <dt>
              <kbd>{k}</kbd>
            </dt>
            <dd>{d}</dd>
          </div>
        ))}
      </dl>
      <div className="dialog-actions">
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
