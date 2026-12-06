// wrathnote: P15. Fills a database row from a workout pasted into its page.
// The page's blocks and title go through the existing `pages` mutations;
// this only writes the row's empty properties.
import { mutation } from "../../_generated/server";
import { v } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import { requireWorkspaceAccess } from "../../_shared/auth";
import { planWorkoutFill, sessionTitle } from "./fill";

const MAX_TEXT = 200;
const MAX_NOTES = 5000;
const MAX_EXERCISES = 500;

function check(fields: {
  routine?: string; date: string; start?: string; exercises: number; link?: string; notes?: string;
}) {
  const [y, m, d] = fields.date.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fields.date) || day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d) {
    throw new Error("Workout date must be YYYY-MM-DD");
  }
  if (!Number.isInteger(fields.exercises) || fields.exercises < 0 || fields.exercises > MAX_EXERCISES) {
    throw new Error("Exercise count out of range");
  }
  for (const s of [fields.routine, fields.start, fields.link]) {
    if (s !== undefined && s.length > MAX_TEXT) throw new Error("Workout field too long");
  }
  if (fields.notes !== undefined && fields.notes.length > MAX_NOTES) throw new Error("Workout notes too long");
  if (fields.link !== undefined && !/^https?:\/\/\S+$/i.test(fields.link)) {
    throw new Error("Workout link must be a web address");
  }
}

export const fillRow = mutation({
  args: {
    pageId: v.id("pages"),
    fields: v.object({
      routine: v.optional(v.string()),
      date: v.string(),
      start: v.optional(v.string()),
      exercises: v.number(),
      link: v.optional(v.string()),
      notes: v.optional(v.string()),
    }),
  },
  handler: async (ctx, { pageId, fields }) => {
    check(fields);
    const { doc: page } = await requireWorkspaceAccess(ctx, "pages", pageId as Id<"pages">, { write: true });
    const title = page.title?.trim() ? null : sessionTitle(fields.routine, fields.date);
    const dbId = page.rowOfDatabaseId as Id<"databases"> | undefined;
    const db = dbId ? await ctx.db.get(dbId) : null;
    // Same pairing rule as the rest of the fork: the row must name the
    // database, and the database must list the row, in the same workspace.
    const paired = db && !db.trashed
      && (db.rowIds ?? []).includes(pageId)
      && (db.workspaceId ?? null) === (page.workspaceId ?? null);
    if (!paired) return { filled: [] as string[], linkStored: false, title };

    const plan = planWorkoutFill(
      (db.properties ?? []) as never,
      (page.rowProps ?? {}) as Record<string, unknown>,
      fields,
    );
    if (plan.filled.length) {
      await ctx.db.patch(pageId, { rowProps: { ...(page.rowProps ?? {}), ...plan.patch }, updatedAt: Date.now() });
    }
    return { filled: plan.filled, linkStored: plan.linkStored, title };
  },
});
