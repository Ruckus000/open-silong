// wrathnote: P15. The order of writes when a workout is pasted.
import { describe, expect, test, vi } from "vitest";
import { startWorkoutPaste } from "./pasteWorkout";

const TEXT = `Push Day
Thursday, Oct 22, 2026 at 7:30pm

Bench Press
Set 1: 135 lbs x 8

@hevyapp
https://hevy.com/workout/abc123`;

const args = { pageId: "p", block: { id: "b", type: "paragraph" as const, text: "" }, anchorEmpty: true };

function deps(fillResult: unknown = { filled: ["Date"], linkStored: true, title: "Push Day · Oct 22" }) {
  return {
    fillRow: vi.fn(async () => {
      if (fillResult instanceof Error) throw fillResult;
      return fillResult as { filled: string[]; linkStored: boolean; title: string | null };
    }),
    insertBlocksAfter: vi.fn(async () => undefined),
    setTitle: vi.fn(async () => undefined),
  };
}

describe("startWorkoutPaste", () => {
  test("anything that is not a workout is declined, and nothing is written", () => {
    const d = deps();
    expect(startWorkoutPaste({ ...args, text: "just a note" }, d)).toBeNull();
    expect(d.fillRow).not.toHaveBeenCalled();
  });

  test("fills the row, inserts the blocks without the stored link, then names the page", async () => {
    const d = deps();
    const done = startWorkoutPaste({ ...args, text: TEXT }, d);
    expect(await done).toEqual({ blocks: 2, filled: ["Date"] });
    expect(d.fillRow).toHaveBeenCalledWith({
      pageId: "p",
      fields: {
        routine: "Push Day", date: "2026-10-22", start: "7:30pm", exercises: 1,
        link: "https://hevy.com/workout/abc123",
      },
    });
    const inserted = d.insertBlocksAfter.mock.calls[0] as unknown as [{ blocks: { text: string }[]; replaceAnchor: boolean; anchorBlockId: string }];
    expect(inserted[0].blocks.map((b) => b.text)).toEqual(["Bench Press", "Set 1: 135 lbs × 8"]);
    expect(inserted[0]).toMatchObject({ anchorBlockId: "b", replaceAnchor: true });
    expect(d.setTitle).toHaveBeenCalledWith("p", "Push Day · Oct 22");
  });

  test("description lines go to Notes", async () => {
    const d = deps();
    await startWorkoutPaste({ ...args, text: TEXT.replace("7:30pm\n", "7:30pm\nShort on time\n") }, d);
    expect(d.fillRow).toHaveBeenCalledWith(expect.objectContaining({
      fields: expect.objectContaining({ notes: "Short on time" }),
    }));
  });

  test("the link stays on the page when no property took it, and a titled page keeps its title", async () => {
    const d = deps({ filled: [], linkStored: false, title: null });
    await startWorkoutPaste({ ...args, text: TEXT }, d);
    const inserted = d.insertBlocksAfter.mock.calls[0] as unknown as [{ blocks: { text: string }[] }];
    expect(inserted[0].blocks.at(-1)?.text).toBe("https://hevy.com/workout/abc123");
    expect(d.setTitle).not.toHaveBeenCalled();
  });

  test("if filling the row fails, the workout still lands on the page, link included", async () => {
    const d = deps(new Error("Not found"));
    await expect(startWorkoutPaste({ ...args, text: TEXT }, d)).resolves.toEqual({ blocks: 3, filled: [] });
    expect(d.setTitle).not.toHaveBeenCalled();
  });
});
