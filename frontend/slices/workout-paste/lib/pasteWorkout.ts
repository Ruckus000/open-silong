// wrathnote: P15. A pasted Hevy workout: fill the row's empty properties,
// put the session on the page, then name an untitled page.
import type { Block } from "@/shared/types/domain";
import { parseHevyWorkout } from "./parseHevy";
import { workoutBlocks } from "./workoutBlocks";

export interface WorkoutPasteDeps {
  fillRow: (args: {
    pageId: string;
    fields: {
      routine?: string; date: string; start?: string; exercises: number; link?: string; notes?: string;
    };
  }) => Promise<{ filled: string[]; linkStored: boolean; title: string | null }>;
  insertBlocksAfter: (args: {
    pageId: string; anchorBlockId: string; blocks: Block[]; replaceAnchor?: boolean;
  }) => Promise<unknown>;
  setTitle: (pageId: string, title: string) => Promise<unknown>;
}

/** Null when `text` is not a Hevy workout (the paste is left alone);
 *  otherwise the running writes. */
export function startWorkoutPaste(
  args: { pageId: string; block: Block; text: string; anchorEmpty: boolean },
  deps: WorkoutPasteDeps,
): Promise<{ blocks: number; filled: string[] }> | null {
  const w = parseHevyWorkout(args.text);
  if (!w) return null;
  return (async () => {
    const fields = {
      date: w.date,
      start: w.start,
      exercises: w.exercises.length,
      ...(w.title ? { routine: w.title } : {}),
      ...(w.link ? { link: w.link } : {}),
      ...(w.description.length ? { notes: w.description.join(" ") } : {}),
    };
    // Not being a row, or a failed fill, must not lose the workout itself.
    const filled = await deps.fillRow({ pageId: args.pageId, fields }).catch(() => null);
    const blocks = workoutBlocks(w, { includeLink: !filled?.linkStored });
    await deps.insertBlocksAfter({
      pageId: args.pageId, anchorBlockId: args.block.id, blocks, replaceAnchor: args.anchorEmpty,
    });
    if (filled?.title) await deps.setTitle(args.pageId, filled.title);
    return { blocks: blocks.length, filled: filled?.filled ?? [] };
  })();
}
