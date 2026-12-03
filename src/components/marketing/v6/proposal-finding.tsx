import Image from "next/image";
import {
  ClipboardCheck,
  GraduationCap,
  ListChecks,
  Search,
  TrendingUp,
} from "lucide-react";

import { ProposalFindingMotion } from "./proposal-finding-motion";
import "./proposal-finding.css";

const STEPS = [
  {
    id: "observe",
    label: "Observe",
    module: "Gemba",
    nav: "Gemba walk",
    alt: "Completed Gemba walk showing a packaging observation and its recorded answer",
    Icon: Search,
  },
  {
    id: "act",
    label: "Act",
    module: "Actions",
    nav: "Actions",
    alt: "Actions list showing assigned work, due dates, and statuses",
    Icon: ListChecks,
  },
  {
    id: "solve",
    label: "Solve",
    module: "Problem solving",
    nav: "Problem solving",
    alt: "Problem-solving case showing the why chain and fishbone board",
    Icon: ClipboardCheck,
  },
  // TODO(ATELIER): Replace the real charter preview with a capture that also shows Forecast target and Validated actual.
  {
    id: "improve",
    label: "Improve",
    module: "Projects & Benefits",
    nav: "Projects",
    alt: "Project charter showing its problem statement and objective",
    Icon: TrendingUp,
  },
  {
    id: "learn",
    label: "Learn",
    module: "Standards & skills",
    nav: "LSS White Belt Training",
    alt: "Published course showing version details and version history",
    Icon: GraduationCap,
  },
] as const;

const indexLabel = (index: number) => String(index + 1).padStart(2, "0");

export function ProposalFinding() {
  return (
    <section
      id="why"
      className="proposal-finding"
      aria-labelledby="v6-why-title"
    >
      <ProposalFindingMotion />
      <div className="proposal-finding__track">
        <div className="proposal-finding__stage">
          <div className="proposal-finding__intro">
            <div className="proposal-finding__headline">
              <p className="proposal-finding__eyebrow">From one finding</p>
              <h2 id="v6-why-title">
                One finding. Every next step <span>connected.</span>
              </h2>
            </div>
            <ol className="proposal-finding__rail" aria-hidden="true">
              {STEPS.map((step, index) => (
                <li key={step.id} className="proposal-finding__rail-row">
                  <span className="proposal-finding__dot" />
                  <span className="proposal-finding__rail-number">
                    {indexLabel(index)}
                  </span>
                  <span className="proposal-finding__rail-name">
                    {step.label}
                  </span>
                  <span className="proposal-finding__rail-module">
                    {step.module}
                  </span>
                </li>
              ))}
            </ol>
          </div>
          <ol
            className="proposal-finding__cards"
            aria-label="Five steps from one finding"
          >
            {STEPS.map(({ id, label, module, nav, alt, Icon }, index) => (
              <li
                key={id}
                className="proposal-finding__card"
                data-finding-card={index}
              >
                <div className="proposal-finding__card-head">
                  <h3>
                    <span>{indexLabel(index)}</span> {label}
                  </h3>
                  <span className="proposal-finding__chip">
                    <Icon size={15} aria-hidden="true" />
                    {module}
                  </span>
                </div>
                <figure
                  className="proposal-finding__window"
                  role="img"
                  aria-label={alt}
                >
                  <div className="proposal-finding__chrome" aria-hidden="true">
                    <span className="proposal-finding__window-dots">
                      <i />
                      <i />
                      <i />
                    </span>
                    <span>
                      Platform{" "}
                      <span className="proposal-finding__separator">›</span>{" "}
                      {nav}
                    </span>
                  </div>
                  <div className="proposal-finding__capture" aria-hidden="true">
                    {(["light", "dark"] as const).map((theme) => (
                      <Image
                        key={theme}
                        className={`proposal-finding__image proposal-finding__image--${theme}`}
                        src={`/images/landing-proposal/finding/${id}-${theme}.webp`}
                        sizes="(min-width: 1200px) 555px, (min-width: 1024px) 44vw, (min-width: 768px) 610px, 90vw"
                        fill
                        alt=""
                      />
                    ))}
                  </div>
                </figure>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
