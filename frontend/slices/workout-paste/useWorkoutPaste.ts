"use client";

// wrathnote: P15. The editor's paste interceptor for Hevy workouts, wired
// in DashboardShell through NotionAppProvider's `pasteInterceptor` slot.
import { useCallback } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { PasteInterceptor } from "@/slices/editor";
import { reportError } from "@/shared/lib/error";
import { startWorkoutPaste } from "./lib/pasteWorkout";

const asPageId = (s: string): Id<"pages"> => s as Id<"pages">;

export function useWorkoutPaste(): PasteInterceptor {
  const fillRow = useMutation(api.features.workouts.mutations.fillRow);
  const insertBlocksAfter = useMutation(api.pages.insertBlocksAfter);
  const updatePage = useMutation(api.pages.update);

  return useCallback<PasteInterceptor>((args) => {
    const run = startWorkoutPaste(args, {
      fillRow: ({ pageId, fields }) => fillRow({ pageId: asPageId(pageId), fields }),
      insertBlocksAfter: ({ pageId, ...rest }) => insertBlocksAfter({ pageId: asPageId(pageId), ...rest }),
      setTitle: (pageId, title) => updatePage({ pageId: asPageId(pageId), patch: { title } }),
    });
    if (!run) return false;
    run
      .then(({ filled }) => {
        toast.success(filled.length ? `Workout pasted. Filled ${filled.join(", ")}` : "Workout pasted");
      })
      .catch((err: unknown) => {
        toast.error(reportError("workout-paste", err).message);
      });
    return true;
  }, [fillRow, insertBlocksAfter, updatePage]);
}
