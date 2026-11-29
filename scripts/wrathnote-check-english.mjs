// wrathnote: fails CI when untranslated Indonesian text appears in UI/backend strings (blocks upstream-sync regressions)
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

// wrathnote: id-ok the word list itself is Indonesian
export const WORDS = (
  // wrathnote: id-ok
  "tidak belum berhasil gagal sudah silakan kamu akun kunci simpan hapus batal coba lagi buka halaman " +
  // wrathnote: id-ok
  "ditemukan berwenang masuk keluar untuk dengan yang bisa harus sedang memuat menyiapkan membuka kembali " +
  // wrathnote: id-ok
  "beranda klaim daftar pengguna tamu salin tersedia terpasang perbaikan panduan berlaku perlu apapun " +
  // wrathnote: id-ok
  "baru pilih bukan klik punya pakai setelah sebelum dulu tempel semua dibuat disimpan muncul akses kapan ganti pertama isi " +
  // wrathnote: id-ok
  "mengisi hubungkan atau situs tutup pesan judul terlalu kosong lewat balasan langkah milikmu empat lengkap contoh jalankan beri eksternal pengunjung " +
  // wrathnote: id-ok (recall: common UI phrases)
  "akan anda dari pada dalam oleh jika juga karena terjadi kesalahan mohon tunggu selamat datang ubah tambah kirim cari " +
  // wrathnote: id-ok
  "pengaturan unggah unduh bagikan tautan sembunyikan tampilkan ekspor impor selesai konfirmasi undangan undang anggota " +
  // wrathnote: id-ok
  "peran dicabut kedaluwarsa yakin sandi kuota habis batas harian buat perubahan tersimpan berkas didukung hasil"
).split(/\s+/);

const WORD_RE = new RegExp(`(?<![\\p{L}])(${WORDS.join("|")})(?![\\p{L}])`, "iu");
// wrathnote: built by concatenation so this line carries no marker text of its own.
const MARKER = "wrathnote:" + " id-ok";
// wrathnote: .jsx and .cjs are scanned too.
const EXTS = new Set([".ts", ".tsx", ".mjs", ".js", ".jsx", ".cjs"]);
const ROOTS = ["app", "frontend", "convex", "scripts"];
const SKIP_DIRS = new Set(["node_modules", "_generated"]);

export function findIndonesian(source, fileName) {
  const kind = /\.(tsx|jsx)$/.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  // wrathnote: the marker counts only outside string/JSX text, so a literal that
  // happens to contain the marker text cannot suppress itself or the next line.
  const spans = [];
  const candidates = [];
  const check = (text, pos, end) => {
    spans.push([pos, end]);
    const m = WORD_RE.exec(text);
    if (!m) return;
    const line = sf.getLineAndCharacterOfPosition(pos).line + 1;
    candidates.push({ file: fileName, line, word: m[1].toLowerCase(), text: text.trim().replace(/\s+/g, " ").slice(0, 80) });
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      check(node.text, node.getStart(sf), node.getEnd());
    } else if (ts.isJsxText(node)) {
      const lead = node.getFullText(sf).length - node.getFullText(sf).trimStart().length;
      check(node.text, node.getFullStart() + lead, node.getEnd());
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  // wrathnote: blank literal spans (keeping newlines) before looking for the marker.
  const chars = source.split(""); // UTF-16 units, matching TS positions
  for (const [a, b] of spans) for (let i = a; i < b; i++) if (chars[i] !== "\n" && chars[i] !== "\r") chars[i] = " ";
  const lines = chars.join("").split(/\r?\n/);
  const suppressed = (line) =>
    (lines[line - 1] ?? "").includes(MARKER) || (lines[line - 2] ?? "").includes(MARKER);
  return candidates.filter((h) => !suppressed(h.line));
}

export function scanRepo(root) {
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p);
      } else if (EXTS.has(path.extname(e.name)) && !/\.test\.[^.]+$/.test(e.name)) {
        hits.push(...findIndonesian(fs.readFileSync(p, "utf8"), path.relative(root, p)));
      }
    }
  };
  for (const r of ROOTS) if (fs.existsSync(path.join(root, r))) walk(path.join(root, r));
  return hits;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hits = scanRepo(process.cwd());
  for (const h of hits) console.log(`${h.file}:${h.line}  ${h.word}  "${h.text}"`);
  if (hits.length) {
    console.log(`${hits.length} untranslated string(s)`);
    process.exit(1);
  }
  console.log("English check: clean");
}
