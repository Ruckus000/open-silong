// wrathnote: P15. A paste interceptor from the registry sees plain-text
// pastes first; the markdown path runs only when it declines.
import { describe, expect, test, vi } from "vitest";
import type { ClipboardEvent } from "react";
import type { Block } from "@/shared/types/domain";
import { handleMarkdownPaste } from "./pasteHandler";

function pasteEvent(text: string, targetText = "") {
  const el = document.createElement("div");
  el.innerText = targetText;
  const e = {
    clipboardData: { getData: (t: string) => (t === "text/plain" ? text : "") },
    currentTarget: el,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
  return e as unknown as ClipboardEvent<HTMLElement> & { preventDefault: ReturnType<typeof vi.fn> };
}

const block: Block = { id: "b1", type: "paragraph", text: "" };

describe("handleMarkdownPaste with an interceptor", () => {
  test("a taken paste skips the browser and the markdown path", () => {
    const insertBlocksAfter = vi.fn(() => Promise.resolve());
    const intercept = vi.fn(() => true);
    const e = pasteEvent("# a\n# b");
    expect(handleMarkdownPaste(e, { pageId: "p", block, insertBlocksAfter, intercept })).toBe(true);
    expect(intercept).toHaveBeenCalledWith({ pageId: "p", block, text: "# a\n# b", anchorEmpty: true });
    expect(e.preventDefault).toHaveBeenCalled();
    expect(insertBlocksAfter).not.toHaveBeenCalled();
  });

  test("a declined paste falls through to markdown", () => {
    const insertBlocksAfter = vi.fn(() => Promise.resolve());
    const e = pasteEvent("# a\n# b");
    handleMarkdownPaste(e, { pageId: "p", block, insertBlocksAfter, intercept: () => false });
    expect(insertBlocksAfter).toHaveBeenCalled();
  });

  test("the interceptor knows when the block already has text", () => {
    const intercept = vi.fn(() => false);
    handleMarkdownPaste(pasteEvent("x", "existing"), {
      pageId: "p", block: { ...block, text: "existing" }, insertBlocksAfter: vi.fn(), intercept,
    });
    expect(intercept).toHaveBeenCalledWith(expect.objectContaining({ anchorEmpty: false }));
  });

  test("code blocks never reach the interceptor", () => {
    const intercept = vi.fn(() => true);
    const e = pasteEvent("anything");
    expect(handleMarkdownPaste(e, {
      pageId: "p", block: { ...block, type: "code" }, insertBlocksAfter: vi.fn(), intercept,
    })).toBe(false);
    expect(intercept).not.toHaveBeenCalled();
  });
});
