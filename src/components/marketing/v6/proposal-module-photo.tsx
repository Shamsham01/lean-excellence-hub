import Image from "next/image";

import "./proposal-module-photo.css";

const MODULE_PHOTOS = {
  gemba: {
    filename: "gemba.webp",
    alt: "Two production team members observe packaging equipment on the factory floor.",
  },
  "five-s": {
    filename: "5s.webp",
    alt: "A production worker checks tools arranged on a shadow board.",
  },
  suggestions: {
    filename: "suggestions.webp",
    alt: "A production worker drops a suggestion into a wall-mounted box.",
  },
  "training-skills": {
    filename: "training.webp",
    alt: "A trainer presents at a whiteboard while a team follows along.",
  },
} as const;

type ModulePhotoId = keyof typeof MODULE_PHOTOS;

export function hasProposalModulePhoto(id: string): id is ModulePhotoId {
  return Object.hasOwn(MODULE_PHOTOS, id);
}

export function ProposalModulePhoto({ id }: { id: string }) {
  if (!hasProposalModulePhoto(id)) return null;

  const { filename, alt } = MODULE_PHOTOS[id];

  return (
    <div className="proposal-module-photo" data-shot={id}>
      <Image
        src={`/images/landing-proposal/modules/${filename}`}
        alt={alt}
        width={1440}
        height={900}
        sizes="(max-width: 767px) calc(100vw - 80px), (max-width: 1295px) calc(50vw - 82px), 560px"
      />
    </div>
  );
}
