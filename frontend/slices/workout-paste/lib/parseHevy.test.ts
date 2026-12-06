// wrathnote: P15. Hevy's "copy workout" text, pasted into a page, becomes the
// session layout instead of one lump of text.
import { describe, expect, test } from "vitest";
import { parseHevyWorkout } from "./parseHevy";
import { workoutBlocks } from "./workoutBlocks";

const SAMPLE = `Push Day
Thursday, Oct 22, 2026 at 7:30pm
Short on time today

Cycling

Bench Press (Barbell)
"RIR: 2/1
Added a pause on the last set"
Set 1: 95 lbs x 10 [Warmup]
Set 2: 135 lbs x 8

Plank
Set 1: 1min 0s

@hevyapp
https://hevy.com/workout/abc123`;

describe("parseHevyWorkout", () => {
  test("reads the title, date, start time, description, exercises and link", () => {
    expect(parseHevyWorkout(SAMPLE)).toEqual({
      title: "Push Day",
      date: "2026-10-22",
      start: "7:30pm",
      description: ["Short on time today"],
      exercises: [
        { name: "Cycling", sets: [] },
        {
          name: "Bench Press (Barbell)",
          note: "RIR: 2/1. Added a pause on the last set",
          sets: ["Set 1: 95 lbs × 10 [Warmup]", "Set 2: 135 lbs × 8"],
        },
        { name: "Plank", sets: ["Set 1: 1min 0s"] },
      ],
      link: "https://hevy.com/workout/abc123",
    });
  });

  test("the title line is optional", () => {
    const w = parseHevyWorkout(SAMPLE.split("\n").slice(1).join("\n"));
    expect(w?.title).toBeUndefined();
    expect(w?.date).toBe("2026-10-22");
  });

  test("Windows line endings, stray spaces and a zero-padded day", () => {
    const text = "Leg Day  \r\nSaturday, Nov 07, 2026 at 11:52am \r\n\r\nLeg Press\r\nSet 1: 200 lbs x 10\r\n";
    const w = parseHevyWorkout(text);
    expect(w).toMatchObject({ title: "Leg Day", date: "2026-11-07", start: "11:52am" });
    expect(w?.exercises).toEqual([{ name: "Leg Press", sets: ["Set 1: 200 lbs × 10"] }]);
  });

  test("full month names and 24-hour times", () => {
    const w = parseHevyWorkout("Monday, September 7, 2026 at 18:05\n\nRow\nSet 1: 50 kg x 12");
    expect(w).toMatchObject({ date: "2026-09-07", start: "18:05" });
  });

  test("a sentence in its own paragraph is a description, a short name is an exercise", () => {
    const text = [
      "Thursday, Sep 24, 2026 at 7:00pm", "",
      "Had to skip the rower because it was taken", "",
      "Cycling 6min", "",
      "Curl", "Set 1: 30 lbs x 10",
    ].join("\n");
    const w = parseHevyWorkout(text);
    expect(w?.description).toEqual(["Had to skip the rower because it was taken"]);
    expect(w?.exercises.map((e) => e.name)).toEqual(["Cycling 6min", "Curl"]);
  });

  test("a note on one line keeps its text and loses its quotes", () => {
    const w = parseHevyWorkout('Friday, Oct 9, 2026 at 4:31pm\n\nCurl\n"Felt easy."\nSet 1: 30 lbs x 10');
    expect(w?.exercises[0].note).toBe("Felt easy.");
  });

  test("lines of a note that end in punctuation are joined with a space", () => {
    const w = parseHevyWorkout('Friday, Oct 9, 2026 at 4:31pm\n\nCurl\n"Felt easy.\nGo up next time"\nSet 1: 30 lbs x 10');
    expect(w?.exercises[0].note).toBe("Felt easy. Go up next time");
  });

  test.each([
    ["plain prose", "I went to the gym today and it was great.\nThen I went home."],
    ["markdown", "# Plan\n\n- squat\n- bench"],
    ["a date line alone", "Thursday, Oct 22, 2026 at 7:30pm\n\nJust thinking about lifting"],
    ["sets with no date line", "Bench\nSet 1: 135 lbs x 8"],
    ["an impossible date", "Thursday, Feb 30, 2026 at 7:30pm\n\nBench\nSet 1: 135 lbs x 8"],
    ["empty", ""],
  ])("%s is not a Hevy workout", (_label, text) => {
    expect(parseHevyWorkout(text)).toBeNull();
  });

  test("a date line and a Hevy link are enough", () => {
    const w = parseHevyWorkout("Thursday, Oct 22, 2026 at 7:30pm\n\n@hevyapp\nhttps://hevy.com/workout/xyz");
    expect(w).toMatchObject({ exercises: [], link: "https://hevy.com/workout/xyz" });
  });
});

describe("workoutBlocks", () => {
  const w = parseHevyWorkout(SAMPLE)!;

  test("description, then a heading per exercise, its note in italics, a bullet per set", () => {
    const blocks = workoutBlocks(w, { includeLink: false });
    expect(blocks.map((b) => [b.type, b.text])).toEqual([
      ["paragraph", "Short on time today"],
      ["h3", "Cycling"],
      ["h3", "Bench Press (Barbell)"],
      ["paragraph", "_RIR: 2/1. Added a pause on the last set_"],
      ["bullet", "Set 1: 95 lbs × 10 [Warmup]"],
      ["bullet", "Set 2: 135 lbs × 8"],
      ["h3", "Plank"],
      ["bullet", "Set 1: 1min 0s"],
    ]);
  });

  test("the link becomes the last block when it has nowhere else to go", () => {
    const blocks = workoutBlocks(w, { includeLink: true });
    expect(blocks.at(-1)).toMatchObject({ type: "paragraph", text: "https://hevy.com/workout/abc123" });
  });

  test("every block has its own id", () => {
    const ids = workoutBlocks(w, { includeLink: true }).map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("an underscore in a note does not break the italics", () => {
    const blocks = workoutBlocks({ ...w, description: [], exercises: [{ name: "Curl", note: "snake_case grip", sets: [] }] }, { includeLink: false });
    expect(blocks[1].text).toBe("*snake_case grip*");
  });
});
