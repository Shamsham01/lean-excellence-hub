export const PPS_HIGHLIGHT_RING_CLASS = "ring-2 ring-primary/40";

const highlightTimers = new Map<string, number>();

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") {
    return true;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function scrollAndHighlight(element: HTMLElement): void {
  const reduced = prefersReducedMotion();
  element.scrollIntoView({
    block: "start",
    behavior: reduced ? "auto" : "smooth",
  });
  element.focus({ preventScroll: true });
  const classNames = PPS_HIGHLIGHT_RING_CLASS.split(" ");
  element.classList.add(...classNames);
  const key = element.id || element.tagName;
  const previous = highlightTimers.get(key);
  if (previous) {
    window.clearTimeout(previous);
  }
  const timer = window.setTimeout(() => {
    element.classList.remove(...classNames);
    highlightTimers.delete(key);
  }, 2000);
  highlightTimers.set(key, timer);
}
