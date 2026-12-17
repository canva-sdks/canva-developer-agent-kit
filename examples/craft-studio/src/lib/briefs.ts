import type { AspectRatio } from "./craft";

export type CraftBrief = {
  id: string;
  label: string;
  aspect: AspectRatio;
  prompt: string;
};

/** Starter prompts aimed at the kinds of images CRAFT is evaluated for. */
export const BRIEFS: CraftBrief[] = [
  {
    id: "infographic",
    label: "Infographic",
    aspect: "portrait_2_3",
    prompt:
      'A clean editorial infographic poster titled "Ocean Plastics 2026". Three large stat callouts: "11 million tons" enter the ocean each year, "1 in 3" fish contain microplastics, and "2040" is the target to cut inflow in half. A simple wave illustration, deep teal and sand, generous margins, readable sans-serif type, no watermark.',
  },
  {
    id: "poster",
    label: "Poster",
    aspect: "portrait_2_3",
    prompt:
      'A print poster for a fictional jazz night called "Late Harbor". Large title, the date "Friday 12 June", and the venue "The Lantern Room". Midnight blue, cream, and brass. Strong typography, letterpress texture, no photographs of real people.',
  },
  {
    id: "portrait",
    label: "Portrait",
    aspect: "portrait_4_5",
    prompt:
      "A natural-light portrait of a ceramicist in her studio, clay-dusted apron, window light from the left, shallow depth of field, quiet film photograph, no text.",
  },
  {
    id: "landscape",
    label: "Landscape",
    aspect: "landscape",
    prompt:
      "A wide coastal landscape at first light, wet sand, a line of dark rocks, pale sky, photographic and still, no people, no text.",
  },
  {
    id: "product",
    label: "Product",
    aspect: "square",
    prompt:
      "Studio product photograph of a matte stoneware pour-over carafe on warm limestone, soft north light, one quiet shadow, no label, no logo, no text.",
  },
  {
    id: "campaign",
    label: "Campaign",
    aspect: "landscape",
    prompt:
      'A marketing hero for a fictional coffee subscription called "Monday Kiln". The headline "Roasted on Monday." set in a confident serif, a ceramic cup and a linen napkin, warm morning light, clear space around the words.',
  },
];
