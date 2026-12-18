// Whether a drag is under way, for the workspace shortcuts: a keyboard drag owns the arrow keys,
// Space, Enter and Escape, and number or letter keys must not switch views or undo mid-drag. The
// two drag surfaces (Ranking, Tiers) set it from their drag handlers.
let active = false;

export const setDragActive = (value: boolean) => {
  active = value;
};
export const isDragActive = () => active;

/** Read by screen readers when a drag handle is focused (the `screenReaderInstructions` of both boards). */
export const DRAG_INSTRUCTIONS = { draggable: "Press Space to pick up. Use the arrow keys to move, Space to drop, Escape to cancel." };
