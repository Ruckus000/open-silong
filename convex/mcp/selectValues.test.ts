// wrathnote: P9. MCP wrote options as {id, value} and rows as raw labels; the
// app renders {id, name, color} and matches rows by option id.
import { describe, expect, test } from "vitest";
import { decodeSelect, encodeSelect, normalizeOptions } from "./selectValues";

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
