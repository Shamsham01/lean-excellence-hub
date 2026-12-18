/**
 * Shared sizing for Problem Solving row actions (why steps, chains, fishbone
 * causes). At least 44px tall on touch / coarse pointers and ~36px with a fine
 * pointer, with readable text-sm labels. Use with the Button component's
 * outline / secondary / destructive variants rather than bare text links.
 */
export const PS_TOUCH_ACTION_CLASS =
  "h-auto min-h-11 px-3.5 py-2 text-sm pointer-fine:min-h-9";

/** Gap between adjacent row actions so they are easy to hit separately. */
export const PS_TOUCH_ACTION_GAP_CLASS = "gap-2.5";

/** Dropdown menu rows for the same row actions (e.g. the fishbone ⋯ menu). */
export const PS_MENU_ITEM_CLASS = "min-h-11 px-3 text-sm pointer-fine:min-h-9";
