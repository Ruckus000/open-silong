// wrathnote: tests for the English-text checker (blocks untranslated Indonesian strings)
// @vitest-environment node
import { describe, it, expect } from "vitest";
import { findIndonesian } from "./wrathnote-check-english.mjs";

describe("findIndonesian", () => {
  it("flags a plain string literal", () => {
    expect(findIndonesian(`throw new Error("Tidak ditemukan");`, "a.ts")).toMatchObject([{ line: 1, word: "tidak" }]);
  });
  it("flags JSX text and template literals", () => {
    const src = `const A = () => <p>Belum ada token.</p>;\nconst b = \`Halaman \${x} gagal\`;`;
    expect([...new Set(findIndonesian(src, "a.tsx").map((h) => h.line))]).toEqual([1, 2]);
  });
  it("ignores comments and regex literals", () => {
    expect(findIndonesian(`// tidak apa-apa\n/* gagal */\nconst r = /Tidak ditemukan/i;`, "a.ts")).toEqual([]);
  });
  it("does not flag English that merely contains a listed word as a substring", () => {
    expect(findIndonesian(`const s = "untidak"; const t = "Dan said lagoon";`, "a.ts")).toEqual([]);
  });
  it("id-ok marker suppresses only its own line or the next line", () => {
    const src = `// wrathnote: id-ok AI trigger words\nconst a = "halaman ini";\nconst b = "halaman ini";`;
    expect(findIndonesian(src, "a.ts").map((h) => h.line)).toEqual([3]);
  });
  it("flags JSX attribute strings", () => {
    expect(findIndonesian(`const A = () => <button aria-label="Tutup" />;`, "a.tsx")).toMatchObject([{ line: 1, word: "tutup" }]);
  });
  it("flags a sentence without relying on 'dengan'", () => {
    expect(findIndonesian(`const s = "Instance Silong baru. Empat langkah dan workspace ini milikmu";`, "a.ts")).toMatchObject([{ word: "baru" }]);
  });
  // wrathnote: recall check for common Indonesian UI phrases
  it("flags common Indonesian UI phrases", () => {
    // wrathnote: id-ok test fixtures are Indonesian on purpose
    const phrases = [
      "Terjadi kesalahan", "Mohon tunggu", "Selamat datang", "Kirim undangan", "Pengaturan",
      "Unggah file", "Bagikan tautan", "Anda yakin?", "Data akan dihapus", "Perubahan tersimpan",
    ];
    for (const p of phrases) {
      expect(findIndonesian(`const s = ${JSON.stringify(p)};`, "a.ts"), p).toHaveLength(1);
    }
  });
  // wrathnote: the marker only counts in a comment, never inside a string
  it("a string literal containing the marker text does not suppress", () => {
    const marker = "wrathnote:" + " id-ok";
    const same = `const a = "halaman ${marker}";`;
    const prev = `const m = "${marker}";\nconst b = "halaman ini";`;
    expect(findIndonesian(same, "a.ts").map((h) => h.line)).toEqual([1]);
    expect(findIndonesian(prev, "a.ts").map((h) => h.line)).toEqual([2]);
    expect(findIndonesian(`const A = () => <p>${marker}</p>;\nconst b = "halaman";`, "a.tsx").map((h) => h.line)).toEqual([2]);
  });
  it("the marker still works in a JSX comment", () => {
    const src = `const A = () => (\n  <div>\n    {/* ${"wrathnote:" + " id-ok"} */}\n    <p>Halaman</p>\n  </div>\n);`;
    expect(findIndonesian(src, "a.tsx")).toEqual([]);
  });
});
