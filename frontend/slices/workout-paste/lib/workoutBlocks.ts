// wrathnote: P15. The same layout the imported sessions use: a heading per
// exercise, its note in italics, a bullet per set.
import type { Block } from "@/shared/types/domain";
import { uid } from "@/shared/lib/uid";
import type { HevyWorkout } from "./parseHevy";

const italic = (s: string) => (s.includes("_") ? `*${s}*` : `_${s}_`);

export function workoutBlocks(w: HevyWorkout, opts: { includeLink: boolean }): Block[] {
  const out: Block[] = [];
  const push = (type: Block["type"], text: string) => out.push({ id: uid(), type, text });
  for (const line of w.description) push("paragraph", line);
  for (const ex of w.exercises) {
    push("h3", ex.name);
    if (ex.note) push("paragraph", italic(ex.note));
    for (const set of ex.sets) push("bullet", set);
  }
  if (opts.includeLink && w.link) push("paragraph", w.link);
  return out;
}
