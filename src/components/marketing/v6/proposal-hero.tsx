"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Image from "next/image";
import {
  Blocks,
  CalendarDays,
  Camera,
  ChartColumn,
  ClipboardPen,
  Database,
  FileText,
  FolderOpen,
  House,
  Inbox,
  ListChecks,
  Mail,
  MessageSquare,
  NotebookPen,
  Paperclip,
  Presentation,
  Sheet,
  StickyNote,
  TextCursorInput,
} from "lucide-react";

import "./proposal-hero.css";

const NAVIGATION = [
  { label: "Home", icon: House },
  { label: "Maturity", icon: ChartColumn, group: "Improvement" },
  { label: "5S", icon: ClipboardPen },
  { label: "Gemba", icon: Camera },
  { label: "Actions", icon: Inbox },
  { label: "Projects", icon: Blocks },
  { label: "Problem solving", icon: FileText },
  { label: "Suggestions", icon: MessageSquare },
  { label: "Schedule", icon: CalendarDays, group: "Operations" },
] as const;

const TILE_ICONS = [
  Database,
  ChartColumn,
  ClipboardPen,
  Camera,
  Inbox,
  Blocks,
  FileText,
  MessageSquare,
  CalendarDays,
  Sheet,
  Mail,
  TextCursorInput,
  ListChecks,
  FolderOpen,
  StickyNote,
  Paperclip,
  Presentation,
  NotebookPen,
];

type Pose = [x: number, y: number, angle: number];
type PileFrames = {
  sizesPx: number[];
  spawnMs: number[];
  frames: Pose[][];
};

const PULL_AT = 2700;
const PULL_LENGTH = 520;
const STAGGER = 50;
const RUN_LENGTH = 4500;
const ACCENT_TILES = new Set([1, 4, 7, 10, 13, 16]);
const toZeroAngle = (angle: number) =>
  Math.atan2(Math.sin(angle), Math.cos(angle));
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const between = (a: number, b: number, amount: number) => a + (b - a) * amount;
const finiteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function isPileFrames(value: unknown): value is PileFrames {
  if (!value || typeof value !== "object") return false;
  const { sizesPx, spawnMs, frames } = value as Record<string, unknown>;
  const count = TILE_ICONS.length;
  const isTileArray = (candidate: unknown): candidate is unknown[] =>
    Array.isArray(candidate) && candidate.length === count;
  return (
    isTileArray(sizesPx) &&
    sizesPx.every((size) => finiteNumber(size) && size > 0) &&
    isTileArray(spawnMs) &&
    spawnMs.every((ms) => finiteNumber(ms) && ms >= 0 && ms < 2000) &&
    Array.isArray(frames) &&
    frames.length >= 2 &&
    frames.every(
      (frame: unknown) =>
        isTileArray(frame) &&
        frame.every(
          (pose) =>
            Array.isArray(pose) &&
            pose.length === 3 &&
            pose.every(finiteNumber),
        ),
    )
  );
}

function pullEase(progress: number) {
  // Invert the x-axis of cubic-bezier(.55, 0, .18, 1), then read its y-axis.
  let low = 0;
  let high = 1;
  for (let i = 0; i < 10; i++) {
    const t = (low + high) / 2;
    const dt = 1 - t;
    const x = 3 * dt * dt * t * 0.55 + 3 * dt * t * t * 0.18 + t * t * t;
    if (x < progress) low = t;
    else high = t;
  }
  const t = (low + high) / 2;
  return 3 * (1 - t) * t * t + t * t * t;
}

function ActionsBoard() {
  return (
    <div
      className="proposal-hero-window"
      role="img"
      aria-label="Lean Excellence Hub Actions board with Open, In progress and Completed columns"
    >
      <div className="proposal-hero-window-inside" aria-hidden="true">
        <div className="proposal-hero-window-bar">
          <i />
          <i />
          <i />
        </div>
        <div className="proposal-hero-workspace">
          <div className="proposal-hero-sidebar">
            <Image
              src="/brand/leh-horizontal-light.png"
              className="cap-light"
              alt=""
              width={102}
              height={27}
              unoptimized
            />
            <Image
              src="/brand/leh-horizontal-dark.png"
              className="cap-dark"
              alt=""
              width={102}
              height={27}
              unoptimized
            />
            <ul>
              {NAVIGATION.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.label}>
                    {"group" in item ? (
                      <span className="proposal-hero-sidebar-group">
                        {item.group}
                      </span>
                    ) : null}
                    <span
                      className="proposal-hero-sidebar-row"
                      data-current={item.label === "Actions"}
                    >
                      <Icon size={15} data-proposal-hero-slot />
                      {item.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="proposal-hero-board-inset">
            <div className="proposal-hero-board" data-proposal-hero-board>
              <Image
                src="/marketing/v6/hero-planner-light.avif"
                className="cap-light"
                alt=""
                width={1600}
                height={1200}
                sizes="(min-width: 1184px) 925px, (min-width: 768px) 80vw, calc(100vw - 64px)"
                loading="eager"
              />
              <Image
                src="/marketing/v6/hero-planner-dark.avif"
                className="cap-dark"
                alt=""
                width={1600}
                height={1200}
                sizes="(min-width: 1184px) 925px, (min-width: 768px) 80vw, calc(100vw - 64px)"
                loading="eager"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Concept 1: precomputed pile, analytic snap, zero animation on mobile/reduce. */
export function ProposalHero({ actions }: { actions?: ReactNode }) {
  const hero = useRef<HTMLElement | null>(null);
  const tiles = useRef<Array<HTMLSpanElement | null>>([]);
  const hasStarted = useRef(false);

  useEffect(() => {
    const section = hero.current;
    if (!section || hasStarted.current) return;
    if (typeof window.matchMedia !== "function") return;

    const motion = window.matchMedia(
      "(min-width: 768px) and (prefers-reduced-motion: no-preference)",
    );
    const connection = (
      navigator as Navigator & { connection?: { saveData?: boolean } }
    ).connection;
    if (!motion.matches || connection?.saveData) return;

    const request = new AbortController();
    let raf = 0;
    let start = 0;

    function rest() {
      window.cancelAnimationFrame(raf);
      section?.removeAttribute("data-hero-playing");
      section?.style.removeProperty("--proposal-hero-wake");
      section?.querySelector(".proposal-hero-light")?.removeAttribute("style");
    }

    const reduceMotion = () => {
      if (!motion.matches) {
        request.abort();
        rest();
      }
    };
    motion.addEventListener("change", reduceMotion);

    async function play(root: HTMLElement) {
      let data: PileFrames;
      try {
        const response = await fetch(
          "/images/landing-proposal/hero/pile-keyframes.json",
          { signal: request.signal },
        );
        if (!response.ok) return;
        const raw: unknown = await response.json();
        if (!isPileFrames(raw)) return;
        data = raw;
      } catch {
        // A missing optional motion asset must not hide the finished design.
        return;
      }
      if (request.signal.aborted || !motion.matches) return;

      const board = root.querySelector<HTMLElement>(
        "[data-proposal-hero-board]",
      );
      const windowElement = root.querySelector<HTMLElement>(
        ".proposal-hero-window",
      );
      if (!board || !windowElement) return;

      const sectionRect = root.getBoundingClientRect();
      const boardRect = board.getBoundingClientRect();
      const windowRect = windowElement.getBoundingClientRect();
      const scale = Math.min(1, sectionRect.width / 1440);
      const frameLeft = sectionRect.width / 2 - 720 * scale;
      const frameTop = windowRect.top - sectionRect.top - 336 * scale;
      const mapX = (x: number) => frameLeft + x * scale;
      const mapY = (y: number) => frameTop + y * scale;
      const localX = (x: number) => x - sectionRect.left;
      const localY = (y: number) => y - sectionRect.top;

      const sidebarTargets = [
        ...root.querySelectorAll("[data-proposal-hero-slot]"),
      ].map((icon) => {
        const box = icon.getBoundingClientRect();
        return [
          localX(box.x + box.width / 2),
          localY(box.y + box.height / 2),
          0.19,
        ] as const;
      });
      // The positions correspond to the toolbar and first rows of the genuine
      // board capture, not extra interactive controls.
      const boardSlots = [
        [0.1, 0.17],
        [0.16, 0.4],
        [0.16, 0.58],
        [0.16, 0.76],
        [0.5, 0.4],
        [0.5, 0.58],
        [0.5, 0.76],
        [0.84, 0.4],
        [0.84, 0.58],
      ] as const;
      const targets = [
        ...sidebarTargets,
        ...boardSlots.map(
          ([x, y], index) =>
            [
              localX(boardRect.left + boardRect.width * x),
              localY(boardRect.top + boardRect.height * y),
              index === 0 ? 0.31 : 0.56,
            ] as const,
        ),
      ];

      if (targets.length !== TILE_ICONS.length) return;
      tiles.current.forEach((tile, index) => {
        const size = data.sizesPx[index];
        if (tile && size !== undefined) {
          tile.style.width = `${size * scale}px`;
          tile.style.height = `${size * scale}px`;
        }
      });

      const idle = data.frames[0];
      const settled = data.frames.at(-1);
      if (!idle || !settled) return;
      const endpoints = { idle, settled };
      const light = root.querySelector<HTMLElement>(".proposal-hero-light");
      hasStarted.current = true;
      root.setAttribute("data-hero-playing", "");

      function tick(now: number) {
        if (!start) start = now;
        const time = now - start;
        if (time >= RUN_LENGTH) {
          rest();
          return;
        }
        const rawFrame = clamp((time - 700) / 2000) * (data.frames.length - 1);
        const frame = data.frames[Math.floor(rawFrame)] ?? endpoints.idle;
        const next = data.frames[Math.ceil(rawFrame)] ?? endpoints.settled;
        const mix = rawFrame % 1;
        const wake = clamp((time - 2750) / 600);

        root.style.setProperty(
          "--proposal-hero-wake",
          String(0.1 + wake * 0.9),
        );
        if (light) {
          light.style.opacity = String(
            clamp((time - 270) / 430) * clamp((1510 - time) / 810),
          );
        }
        tiles.current.forEach((tile, i) => {
          if (!tile) return;
          const spawn = data.spawnMs[i];
          const initial = endpoints.idle[i];
          const resting = endpoints.settled[i];
          const fromFrame = frame[i];
          const toFrame = next[i];
          const target = targets[i];
          if (
            spawn === undefined ||
            !initial ||
            !resting ||
            !fromFrame ||
            !toFrame ||
            !target
          )
            return;
          let x = mapX(initial[0]);
          let y = mapY(initial[1]);
          let angle = (i - 8.5) * 0.037;
          let tileScale = between(0.6, 0.78, clamp(time / 700));
          let alpha = clamp((time - 120 - 14 * i) / 240);
          const burst = time - 700 - spawn;
          const pull = (time - PULL_AT - STAGGER * i) / PULL_LENGTH;
          if (burst >= 0 && pull <= 0) {
            const blend = clamp(burst / 120);
            x = between(x, mapX(between(fromFrame[0], toFrame[0], mix)), blend);
            y = between(y, mapY(between(fromFrame[1], toFrame[1], mix)), blend);
            angle = between(
              angle,
              between(fromFrame[2], toFrame[2], mix),
              blend,
            );
            tileScale = between(0.78, 1, clamp(burst / 160));
          }
          if (pull > 0) {
            const p = pullEase(clamp(pull));
            const dx = mapX(resting[0]);
            const dy = mapY(resting[1]);
            const cx =
              (dx + target[0]) / 2 + (i % 2 === 0 ? 1 : -1) * 60 * scale;
            const cy = (dy + target[1]) / 2 - (110 + (i % 7) * 10) * scale;
            x = (1 - p) ** 2 * dx + 2 * (1 - p) * p * cx + p ** 2 * target[0];
            y = (1 - p) ** 2 * dy + 2 * (1 - p) * p * cy + p ** 2 * target[1];
            angle = toZeroAngle(resting[2]) * (1 - p);
            tileScale = between(1, target[2], p);
            alpha = clamp((1 - p) / 0.28);
          }
          tile.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) rotate(${angle}rad) scale(${tileScale})`;
          tile.style.opacity = String(alpha);
        });

        raf = window.requestAnimationFrame(tick);
      }
      raf = window.requestAnimationFrame(tick);
    }
    void play(section);

    return () => {
      request.abort();
      rest();
      motion.removeEventListener("change", reduceMotion);
    };
  }, []);

  return (
    <section
      id="connect"
      ref={hero}
      className="proposal-hero"
      aria-labelledby="proposal-hero-title"
      data-snap
    >
      <div className="proposal-hero-copy">
        <h1 id="proposal-hero-title">
          All your CI work, <span>one hub.</span>
        </h1>
        {actions ? (
          <div className="proposal-hero-actions">{actions}</div>
        ) : null}
      </div>
      <ActionsBoard />
      <div className="proposal-hero-motion" aria-hidden="true">
        <div className="proposal-hero-light" />
        {TILE_ICONS.map((Icon, index) => (
          <span
            className="proposal-hero-tile"
            data-accent={ACCENT_TILES.has(index)}
            key={index}
            ref={(element) => {
              tiles.current[index] = element;
            }}
          >
            <Icon strokeWidth={1.7} />
          </span>
        ))}
      </div>
    </section>
  );
}
