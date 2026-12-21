// Animation clips of a 3D model (glTF) for the viewer's controls, without three.js so it is testable.

/** GLTFLoader names a clip without a name `animation_<index>`; the viewer shows those as "Clip <n>" instead. */
const GENERATED_NAME = /^animation_\d+$/;

/**
 * The label of each clip: its name from the file, or `unnamed(n)` (n counting from 1) for a clip without one. Names
 * that occur twice get their number appended, so the list never shows two equal entries.
 */
export function clipLabels(names: string[], unnamed: (n: number) => string): string[] {
  const labels = names.map((name, i) => {
    const trimmed = name.trim();
    return trimmed && !GENERATED_NAME.test(trimmed) ? trimmed : unnamed(i + 1);
  });
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return labels.map((label, i) => ((counts.get(label) ?? 0) > 1 ? `${label} (${i + 1})` : label));
}

/** What the viewer plays: a clip (index into `LoadedModel.animations`), whether it runs, whether it loops. */
export type AnimationState = { clip: number; playing: boolean; loop: boolean };

/** Longest step one frame advances an animation, in seconds: after a pause the first frame does not jump. */
export const MAX_ANIMATION_STEP = 0.1;
