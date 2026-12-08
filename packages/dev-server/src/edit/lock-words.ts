// Why a part of a slide cannot be changed by hand, as one closed set of keys and the
// words each stands for. The editor names a locked part by its key only (`edit-locks`),
// and the page, the hosts and anything they hand on (a note for the author's agent)
// take the words from this table, never words the page sent: the page runs deck code.
// A leaf with no imports, so the page's edit code can carry the table inline. The words
// are the ones a click on the part gives (a test keeps them equal).

export const LOCK_WORDS = {
  /** A text the slide's code or data makes (not a plain string of its own file). */
  code: "This text comes from the slide's layout or data. Ask the assistant to change it.",
  /** A text written in another file than the slide's own (imported data, a shared MDX file). */
  elsewhere: "This text is not part of the slide's own files. Ask the assistant to change it.",
  /** A text the slide shows more than once from one place in its file. */
  shared: "This text appears more than once on the slide. Ask the assistant to change this one.",
  /** A part of a layout the slide's file writes as code, not as plain values. */
  partInCode: "This part is set in code, so it cannot be changed by hand. Ask the assistant to change it.",
  /** A part that is not in the slide's own file. */
  partElsewhere: "This part is not in the slide's own file. Ask the assistant to move it.",
  /** A chart (or a sized picture) the slide's file does not write at the size it shows:
   *  drawn by code of its own or of another file. */
  chartInCode: "This chart is drawn in code. Ask the assistant to change it.",
  /** Two charts of the same size, one of them sized in code: they cannot be told apart. */
  sameSize: "Another part on this slide has the same size, so this one cannot be told apart. Ask the assistant to change it.",
  /** A block of an MDX slide that is built in code. */
  blockInCode: "This part is built in code. Ask the assistant to move or remove it.",
  /** A free layer item hand editing leaves alone: turned, words inside a shape, a block
   *  arrow or a brace (as an imported file brings them). */
  layerKind: "This item is a table, is turned, holds words, or is a block arrow or a brace, so it cannot be changed by hand. Ask the assistant to change it.",
  /** Anything else the click refuses. */
  invalid: "This change cannot be made by hand. Ask the assistant.",
} as const;

export type LockKey = keyof typeof LOCK_WORDS;

export const LOCK_KEYS = Object.keys(LOCK_WORDS) as LockKey[];

/** Whether a value is one of the closed keys. */
export const isLockKey = (v: unknown): v is LockKey => typeof v === "string" && Object.prototype.hasOwnProperty.call(LOCK_WORDS, v);

/** At most this many parts in one survey of a slide (and so in one answer). */
export const SURVEY_MAX = 200;
