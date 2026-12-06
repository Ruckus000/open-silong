// wrathnote: P15. Which row properties a pasted workout fills, and with what.
import { describe, expect, test } from "vitest";
import { planWorkoutFill, sessionTitle } from "./fill";

const props = [
  { id: "d", name: "Date", type: "date" },
  { id: "r", name: "Routine", type: "select", options: [{ id: "opt-push", name: "Push Day", color: "blue" }] },
  { id: "s", name: "Start", type: "text" },
  { id: "e", name: "Exercises", type: "number" },
  { id: "h", name: "Hevy", type: "url" },
  { id: "n", name: "Notes", type: "text" },
];
const fields = {
  routine: "Push Day", date: "2026-10-22", start: "7:30pm",
  exercises: 3, link: "https://hevy.com/workout/abc123", notes: "Short on time today",
};

describe("planWorkoutFill", () => {
  test("fills every matching empty property, a select by its option id", () => {
    expect(planWorkoutFill(props, {}, fields)).toEqual({
      patch: {
        d: { date: "2026-10-22" }, r: "opt-push", s: "7:30pm",
        e: 3, h: "https://hevy.com/workout/abc123", n: "Short on time today",
      },
      filled: ["Date", "Routine", "Start", "Exercises", "Hevy", "Notes"],
      linkStored: true,
    });
  });

  test("never overwrites a value that is already there", () => {
    const plan = planWorkoutFill(props, { d: { date: "2026-01-01" }, n: "mine", e: 0 }, fields);
    expect(plan.patch).not.toHaveProperty("d");
    expect(plan.patch).not.toHaveProperty("n");
    expect(plan.patch).not.toHaveProperty("e");
  });

  test.each([[""], [null], [{ date: "" }], [[]]])("%j counts as empty", (empty) => {
    expect(planWorkoutFill(props, { s: empty }, fields).patch.s).toBe("7:30pm");
  });

  test("a routine with no matching option is left empty, not invented", () => {
    const plan = planWorkoutFill(props, {}, { ...fields, routine: "Leg Day" });
    expect(plan.patch).not.toHaveProperty("r");
    expect(plan.filled).not.toContain("Routine");
  });

  test("option names match without regard to case", () => {
    expect(planWorkoutFill(props, {}, { ...fields, routine: "push day" }).patch.r).toBe("opt-push");
  });

  test("a property of the wrong type is skipped", () => {
    const plan = planWorkoutFill([{ id: "e", name: "Exercises", type: "select", options: [] }], {}, fields);
    expect(plan.patch).toEqual({});
  });

  test("names match without regard to case, and a text Date takes the plain day", () => {
    const plan = planWorkoutFill([{ id: "x", name: "date", type: "text" }], {}, fields);
    expect(plan.patch).toEqual({ x: "2026-10-22" });
  });

  test("the link counts as stored only if it went into a property", () => {
    expect(planWorkoutFill(props.filter((p) => p.id !== "h"), {}, fields).linkStored).toBe(false);
    expect(planWorkoutFill(props, { h: "https://example.com" }, fields).linkStored).toBe(false);
    expect(planWorkoutFill(props, {}, { ...fields, link: undefined }).linkStored).toBe(false);
  });

  test("missing fields fill nothing", () => {
    const plan = planWorkoutFill(props, {}, { date: "2026-10-22", exercises: 0 });
    expect(Object.keys(plan.patch).sort()).toEqual(["d", "e"]);
  });
});

describe("sessionTitle", () => {
  test("routine and short date, like the imported sessions", () => {
    expect(sessionTitle("Push Day", "2026-10-22")).toBe("Push Day · Oct 22");
    expect(sessionTitle("Push Day", "2026-11-07")).toBe("Push Day · Nov 7");
  });
  test("just the date when there is no routine", () => {
    expect(sessionTitle(undefined, "2026-01-05")).toBe("Jan 5");
  });
});
