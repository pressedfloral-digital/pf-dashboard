// The weekly Design Quality rubric — the 23-point version from the
// "Design Quality Metric Rubric" Google Sheet. Each criterion earns 0, ½ or 1
// point. Keys are stored with every graded piece (design_quality_pieces.scores),
// so never reuse or renumber a key: add a new key and bump RUBRIC_VERSION if
// the rubric changes, so old grades still read against the criteria they
// were scored on.

export const RUBRIC_VERSION = 'v23';

export interface RubricCriterion {
  key: string;
  text: string;
}

export interface RubricSection {
  title: string;
  criteria: RubricCriterion[];
}

export const RUBRIC: RubricSection[] = [
  {
    title: 'Bloom Rules',
    criteria: [
      { key: 'bloom_template_shape', text: "Blooms follow the template shape, while taking the client's requests into consideration" },
      { key: 'bloom_tilt', text: 'Flowers in the middle are tilted in the correct direction that the template dictates' },
      { key: 'bloom_color_distribution', text: 'Colors are evenly distributed throughout the design' },
      { key: 'bloom_types_spread', text: "Same flower types aren't next each other and evenly distributed throughout the design" },
      { key: 'bloom_no_center_placement', text: 'No center of any flower is in the bottom middle or in the exact center of the design as a whole' },
      { key: 'bloom_centers_visible', text: "Flower centers aren't covered up by other flowers or greenery" },
      { key: 'bloom_repaired', text: 'Blooms were repaired to look natural if there was a gap between petals. The centers of the flowers were cleaned of any pieces left from preservation.' },
    ],
  },
  {
    title: 'Greenery Rules',
    criteria: [
      { key: 'greenery_organic', text: 'Greenery is organically designed. Organic placement means greenery is in clumps that display the varieties in the bouquet and shows balanced color' },
      { key: 'greenery_outside_direction', text: 'Greenery face the correct direction on the outside of the design according to the template' },
      { key: 'greenery_middle_direction', text: 'Greenery face the correct direction in the middle of the design according to the template lines' },
      { key: 'greenery_staggered', text: 'Greenery placement is staggered and not all the same length' },
      { key: 'greenery_perimeter', text: 'Greenery goes around the whole perimeter of the design' },
      { key: 'greenery_frame_edge', text: "Greenery/flowers don't touch the edge of the frame (excluding designs where the template dictates flower placement on the edge)" },
    ],
  },
  {
    title: 'Overall Balance',
    criteria: [
      { key: 'balance_filler_middle', text: 'Filler flowers and greenery are placed throughout the middle of the design' },
      { key: 'balance_no_overcrowding', text: "There isn't overcrowding in the middle of the design" },
      { key: 'balance_negative_space', text: "Negative space/greenery are distributed evenly throughout the frame (if bouquet was more dense, its okay to be dense but make sure it's evenly dense across the design)" },
      { key: 'balance_centered', text: 'The design is centered within the frame' },
    ],
  },
  {
    title: 'Quality',
    criteria: [
      { key: 'quality_no_shadows', text: 'No harsh shadows are visible' },
      { key: 'quality_cropped_edge', text: 'Image is cropped to the edge of the frame' },
      { key: 'quality_straight', text: 'Image is cropped so it is straight, there is no tilting in any direction.' },
      { key: 'quality_color_adjusted', text: 'The colors of the image are adjusted, if needed, to match the real flowers (not too blue or too warm)' },
      { key: 'quality_in_focus', text: 'The frame is clear and in focus' },
      { key: 'quality_clean_board', text: "The white board looks nice and there aren't any floaties leftover from designing" },
    ],
  },
];

export const RUBRIC_KEYS: string[] = RUBRIC.flatMap(s => s.criteria.map(c => c.key));
export const RUBRIC_MAX = RUBRIC_KEYS.length; // 23

// The 20-point rubric some frames were graded on in the Google Sheets while
// the team was trying it out (Nov 2026). It's only used to read those
// imported frames — new grading always uses the 23-point RUBRIC above. The
// sheets counted a 20-point frame as its score × 23/20, and so do we.
export const RUBRIC_V20: RubricSection[] = [
  {
    title: 'Shape and Balance',
    criteria: [
      { key: 'v20_template_outline', text: "Greenery and blooms follow the template outline, while taking the client's requests into consideration" },
      { key: 'v20_tilt', text: 'Flowers are tilted in the correct direction that the template dictates' },
      { key: 'v20_color_distribution', text: 'Colors are evenly distributed throughout the design' },
      { key: 'v20_types_spread', text: "Same flower types aren't next each other and evenly distributed throughout the design" },
      { key: 'v20_no_center_placement', text: 'No center of any flower is in the bottom middle or in the exact center of the design as a whole' },
      { key: 'v20_centered', text: 'The design is centered within the frame' },
    ],
  },
  {
    title: 'Placement',
    criteria: [
      { key: 'v20_greenery_organic', text: 'Greenery is organically designed. Organic placement means greenery is in clumps that display the varieties in the bouquet and shows balanced color' },
      { key: 'v20_direction', text: 'Blooms and greenery face the correct direction according to the template' },
      { key: 'v20_not_drooping', text: 'Greenery is not drooping or looking saggy' },
      { key: 'v20_staggered', text: 'Greenery placement is staggered around the perimeter of the template and not all the same length' },
      { key: 'v20_frame_edge', text: "Greenery or flowers don't touch the edge of the frame (excluding designs where the template dictates flower placement on the edge)" },
    ],
  },
  {
    title: 'Spacing and Layering',
    criteria: [
      { key: 'v20_filler_middle', text: 'Filler flowers and greenery are placed throughout the middle of the design' },
      { key: 'v20_centers_visible', text: "Flower centers aren't covered up by other flowers or greenery" },
      { key: 'v20_negative_space', text: 'There is negative space/greenery to avoid overcrowding in the middle of the design' },
      { key: 'v20_perimeter', text: 'Greenery goes around the whole perimeter of the design' },
    ],
  },
  {
    title: 'Photo Quality',
    criteria: [
      { key: 'v20_no_shadows', text: 'No harsh shadows are visible' },
      { key: 'v20_cropped_edge', text: 'Image is cropped to the edge of the frame' },
      { key: 'v20_straight', text: 'Image is cropped so it is straight, there is no tilting in any direction.' },
      { key: 'v20_color_adjusted', text: 'The colors of the image are adjusted, if needed, to match the real flowers (not too blue or too warm)' },
      { key: 'v20_in_focus', text: 'The frame is clear and in focus' },
    ],
  },
];

export interface RubricDef {
  version: string;
  label: string;
  sections: RubricSection[];
  keys: string[];
  max: number;
}

function def(version: string, label: string, sections: RubricSection[]): RubricDef {
  const keys = sections.flatMap(s => s.criteria.map(c => c.key));
  return { version, label, sections, keys, max: keys.length };
}

export const RUBRICS: Record<string, RubricDef> = {
  v23: def('v23', '23-point rubric', RUBRIC),
  v20: def('v20', '20-point rubric', RUBRIC_V20),
};

/** The rubric a frame was graded on (design_quality_pieces.rubric_version). */
export function rubricFor(version: string | null | undefined): RubricDef {
  return RUBRICS[version ?? RUBRIC_VERSION] ?? RUBRICS[RUBRIC_VERSION];
}

export const SCORE_OPTIONS = [0, 0.5, 1] as const;
export type CriterionScore = (typeof SCORE_OPTIONS)[number];

/** What a grader can enter in the dashboard: 0, ½ or 1. */
export function isValidScore(v: unknown): v is CriterionScore {
  return v === 0 || v === 0.5 || v === 1;
}

/** What can be stored: anything from 0 to 1 — the imported Google Sheet
 *  grades include the odd ¾ point. */
export function isStoredScore(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

/** Sum of the criteria scored so far, on the frame's own rubric. */
export function pieceTotal(scores: Record<string, number> | null | undefined, version?: string | null): number {
  if (!scores) return 0;
  return rubricFor(version).keys.reduce((s, k) => s + (isStoredScore(scores[k]) ? scores[k] : 0), 0);
}

export function scoredCount(scores: Record<string, number> | null | undefined, version?: string | null): number {
  if (!scores) return 0;
  return rubricFor(version).keys.filter(k => isStoredScore(scores[k])).length;
}

/** A frame's score as points out of 23, the way the sheets compared frames
 *  graded on different rubrics (20-point scores × 23/20). */
export function pieceTotal23(scores: Record<string, number> | null | undefined, version?: string | null): number {
  const rubric = rubricFor(version);
  return pieceTotal(scores, version) * (RUBRIC_MAX / rubric.max);
}

/**
 * How many frames to grade for someone who worked `hours` in the week:
 * under 20 → 1, 20 up to 30 → 2, 30 or more → 3.
 */
export function piecesForHours(hours: number): number {
  if (hours >= 30) return 3;
  if (hours >= 20) return 2;
  return 1;
}

export const MAX_PIECES = 3;
