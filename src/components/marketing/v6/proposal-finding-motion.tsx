"use client";

import { useEffect } from "react";

const clamp = (value: number, max = 1) => Math.min(max, Math.max(0, value));
const easeOut = (value: number) => 1 - (1 - value) ** 3;

/** Native scroll coordinates drive only transforms, opacity and the rail. */
export function ProposalFindingMotion() {
  useEffect(() => {
    const section = document.getElementById("why");
    const track = section?.querySelector<HTMLElement>(
      ".proposal-finding__track",
    );
    const stage = section?.querySelector<HTMLElement>(
      ".proposal-finding__stage",
    );
    if (!section || !track || !stage) return;
    if (typeof window.matchMedia !== "function") return;

    const cards = [
      ...section.querySelectorAll<HTMLElement>("[data-finding-card]"),
    ];
    const rail = [
      ...section.querySelectorAll<HTMLElement>(".proposal-finding__rail-row"),
    ];
    const motion = window.matchMedia("(prefers-reduced-motion: no-preference)");
    const wide = window.matchMedia(
      "(min-width: 768px) and (min-height: 620px)",
    );
    const narrow = window.matchMedia(
      "(max-width: 767px) and (min-height: 480px)",
    );
    let frame = 0;
    let active = -1;
    let mobileOffsets: number[] = [];
    let mobileAdvance = 0;

    const render = () => {
      frame = 0;
      if (section.dataset.stack === "static") return;
      if (section.dataset.stack === "sticky") {
        const cardsTop =
          (cards[0]?.parentElement?.getBoundingClientRect().top ?? 0) +
          window.scrollY;
        const tops = mobileOffsets.map(
          (offset, index) =>
            cardsTop + offset - window.scrollY - 72 - index * 12,
        );
        cards.forEach((card, index) => {
          const covered = clamp(
            (mobileAdvance - (tops[index + 1] ?? Infinity)) /
              Math.max(mobileAdvance, 1),
          );
          card.style.setProperty("--finding-dim", (covered * 0.5).toFixed(3));
          card.style.setProperty(
            "--finding-scale",
            (1 - covered * 0.06).toFixed(3),
          );
        });
        return;
      }

      const stageHeight = stage.offsetHeight;
      const distance = Math.max(1, track.offsetHeight - stageHeight);
      const deckTop = parseFloat(getComputedStyle(stage).top) || 64;
      const position =
        clamp((deckTop - track.getBoundingClientRect().top) / distance) * 4.7;
      const current = Math.min(cards.length - 1, Math.round(position));
      if (current !== active) {
        rail.forEach((row, index) => {
          row.dataset.state =
            index === current ? "current" : index < current ? "done" : "next";
        });
        active = current;
      }

      cards.forEach((card, index) => {
        const progress = clamp((position - (index - 1)) / 0.8);
        const depth = clamp(position - index, 3);
        const translate =
          index > 0 && progress < 1
            ? (1 - easeOut(progress)) * stageHeight
            : -14 * depth;
        card.style.setProperty("--finding-y", `${translate.toFixed(2)}px`);
        card.style.setProperty(
          "--finding-scale",
          (1 - 0.04 * depth).toFixed(3),
        );
        card.style.setProperty(
          "--finding-dim",
          (depth > 0 ? Math.min(0.78, depth * 0.36) : 0).toFixed(3),
        );
        const visible = index === 0 || position > index - 1;
        card.dataset.visible = visible ? "true" : "false";
        card.dataset.covered =
          index < cards.length - 1 && position >= index + 0.8
            ? "true"
            : "false";
        card.dataset.moving =
          visible && Math.abs(position - index) <= 1 ? "true" : "false";
      });
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(render);
    };

    const configure = () => {
      active = -1;
      section.dataset.stack = "static";
      if (motion.matches && wide.matches) section.dataset.stack = "pinned";
      if (motion.matches && narrow.matches) {
        const list = cards[0]?.parentElement;
        const gap = list ? parseFloat(getComputedStyle(list).rowGap) || 0 : 0;
        let offset = 0;
        mobileOffsets = cards.map((card) => {
          const currentOffset = offset;
          offset += card.offsetHeight + gap;
          return currentOffset;
        });
        mobileAdvance = cards[0]?.offsetHeight ?? 0;
        section.dataset.stack = "sticky";
      }
      schedule();
    };

    configure();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", configure);
    motion.addEventListener("change", configure);
    wide.addEventListener("change", configure);
    narrow.addEventListener("change", configure);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", configure);
      motion.removeEventListener("change", configure);
      wide.removeEventListener("change", configure);
      narrow.removeEventListener("change", configure);
      delete section.dataset.stack;
    };
  }, []);

  return null;
}
