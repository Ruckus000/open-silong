// wrathnote: P9. MCP wrote options as {id, value} and rows as raw labels; the
// app renders {id, name, color} and matches rows by option id.
import { describe, expect, test } from "vitest";
import { decodeSelect, encodeSelect, encodeValue, normalizeOptions } from "./selectValues";

const status = {
  name: "Status",
  type: "status",
  options: [
    { id: "a", name: "Backlog", color: "gray" },
    { id: "b", name: "Done", color: "green" },
  ],
};

describe("normalizeOptions", () => {
  test("repairs legacy {id, value} options and keeps their ids", () => {
    expect(normalizeOptions([{ id: "x", value: "Done" }])).toEqual([
      { id: "x", name: "Done", color: "gray" },
    ]);
  });

  test("accepts plain labels and {name, color}", () => {
    const [a, b] = normalizeOptions(["P0", { name: "P1", color: "red" }]);
    expect(a).toMatchObject({ name: "P0", color: "gray" });
    expect(a.id).toBeTruthy();
    expect(b).toMatchObject({ name: "P1", color: "red" });
  });

  test("merges by name: existing ids survive, colors update, new options append", () => {
    const out = normalizeOptions(
      [{ name: "Done", color: "blue" }, "Blocked"],
      [{ id: "x", value: "Backlog" }, { id: "y", value: "Done" }],
    );
    expect(out.map((o) => o.name)).toEqual(["Backlog", "Done", "Blocked"]);
    expect(out[0].id).toBe("x");
    expect(out[1]).toEqual({ id: "y", name: "Done", color: "blue" });
  });

  test("a plain label does not reset an existing color", () => {
    expect(normalizeOptions(["Done"], status.options)[1].color).toBe("green");
  });

  test("an unknown color falls back to gray", () => {
    expect(normalizeOptions([{ name: "P0", color: "chartreuse" }])[0].color).toBe("gray");
  });
});

describe("encodeSelect / decodeSelect", () => {
  test("label becomes the option id, and reads back as the label", () => {
    expect(encodeSelect(status, "Done")).toBe("b");
    expect(decodeSelect(status, "b")).toBe("Done");
  });

  test("an id is accepted as is", () => expect(encodeSelect(status, "b")).toBe("b"));

  test("null and empty string clear the value", () => {
    expect(encodeSelect(status, null)).toBeNull();
    expect(encodeSelect(status, "")).toBeNull();
  });

  test("an unknown label is refused instead of stored", () => {
    expect(() => encodeSelect(status, "Nope")).toThrow(/Status.*Nope.*Backlog, Done/);
  });

  test("multi_select maps every entry", () => {
    const multi = { ...status, type: "multi_select" };
    expect(encodeSelect(multi, ["Done", "Backlog"])).toEqual(["b", "a"]);
    expect(decodeSelect(multi, ["b", "a"])).toEqual(["Done", "Backlog"]);
  });

  test("other types pass through", () => {
    expect(encodeSelect({ name: "N", type: "number" }, 3)).toBe(3);
  });
});

// wrathnote: P14. The app reads a date as {date, end?, time?, endTime?} and
// shows plain text as "Empty".
describe("encodeValue: dates", () => {
  const due = { name: "Due", type: "date" };
  const enc = (v: unknown) => encodeValue(due, v);

  test("a plain day becomes the object the app reads", () => {
    expect(enc("2026-05-20")).toEqual({ date: "2026-05-20" });
  });

  test.each(["2026-05-20T09:30", "2026-05-20 09:30", "2026-05-20T09:30:00"])("%s keeps its time", (v) => {
    expect(enc(v)).toEqual({ date: "2026-05-20", time: "09:30" });
  });

  test("the object form is stored as sent, so what a read returns can be written back", () => {
    const full = { date: "2026-05-20", end: "2026-05-22", time: "09:30", endTime: "17:00" };
    expect(enc(full)).toEqual(full);
  });

  test("unset optional parts are dropped", () => {
    expect(enc({ date: "2026-05-20", end: null, time: "" })).toEqual({ date: "2026-05-20" });
  });

  test("a leap day is a real day", () => expect(enc("2028-02-29")).toEqual({ date: "2028-02-29" }));

  test.each([null, undefined, ""])("%j clears the value", (v) => expect(enc(v)).toBeNull());

  test.each<[unknown]>([
    ["next Tuesday"], ["05/20/2026"], ["2026-5-2"], ["2026-02-30"], ["2026-13-01"], ["2026-05-20T25:00"],
    ["2026-05-20T09:30:00Z"], ["2026-05-20T09:30-05:00"], // an instant is not a wall-clock time
    [20260520], [true], [["2026-05-20"]], [{}], [{ start: "2026-05-20" }], [{ date: "soon" }], [{ time: "09:30" }],
    [{ date: "2026-05-20", end: "later" }], [{ date: "2026-05-20", time: "9:30" }],
    [{ date: "2026-05-20", endTime: "24:00" }], [{ date: "2026-05-20", note: "x" }],
    [{ date: "2026-05-20", constructor: "x" }],
  ])("%j is refused, naming the property and the accepted form", (v) => {
    expect(() => enc(v)).toThrow(/Due.*YYYY-MM-DD/);
  });

  test("select and other types still go through", () => {
    expect(encodeValue(status, "Done")).toBe("b");
    expect(encodeValue({ name: "N", type: "text" }, "2026-05-20")).toBe("2026-05-20");
  });
});
