/** @vitest-environment jsdom */
// wrathnote: P11. `databaseHostFor` lists every database a page embeds
// (convex/_shared/pageContent.ts). The editor read it as "legacy host page" and
// bounced to the database, so the rest of the page could not be read at all.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

const { navigate, state } = vi.hoisted(() => ({
  navigate: vi.fn(),
  state: { trashed: false, page: undefined as any },
}));
const Nothing = vi.hoisted(() => () => null);
const Pass = vi.hoisted(() => ({ children }: { children?: ReactNode }) => children as any);

vi.mock("@/shared/lib/router", () => ({
  useParams: () => ({ id: "p1" }),
  useNavigate: () => navigate,
}));
vi.mock("@/slices/editor/lib/useEditorAdapter", () => ({
  useEditorAdapter: () => ({
    updatePage: vi.fn(), pushRecent: vi.fn(), addBlock: vi.fn(),
    childrenOf: () => [], getDatabase: (id: string) => ({ id, trashed: state.trashed }),
  }),
}));
vi.mock("./hooks/useFullPage", () => ({ useFullPage: () => state.page }));
vi.mock("./hooks/usePageHashScroll", () => ({ usePageHashScroll: () => {} }));
vi.mock("./hooks/useReadReceipt", () => ({ useReadReceipt: () => {} }));
vi.mock("./hooks/useInlineAiShortcut", () => ({ useInlineAiShortcut: () => {} }));
vi.mock("./hooks/useBlockMoveShortcut", () => ({ useBlockMoveShortcut: () => {} }));
vi.mock("./BlockEditor", () => ({ BlockEditor: ({ block }: any) => <p>{block.type}:{block.text}</p> }));
vi.mock("./RowPropertiesPanel", () => ({ RowPropertiesPanel: Nothing }));
vi.mock("./components/ColumnLayoutGroup", () => ({ ColumnLayoutGroup: Nothing }));
vi.mock("./page-editor/HeaderBreadcrumbs", () => ({ HeaderBreadcrumbs: Nothing }));
vi.mock("./page-editor/HeaderActions", () => ({ HeaderActions: Nothing }));
vi.mock("./page-editor/Subpages", () => ({ Subpages: () => <p>subpages</p> }));
vi.mock("./page-editor/PageTitle", () => ({ PageTitle: ({ page }: any) => <h1>{page.title}</h1> }));
vi.mock("@/slices/comments", () => ({ PageCommentsPanel: () => <p>comments</p>, PageCommentsProvider: Pass }));
vi.mock("@/slices/backlinks", () => ({ BacklinksPanel: Nothing }));
vi.mock("@/slices/memory-graph", () => ({ LocalGraphPanel: Nothing }));
vi.mock("@/slices/sharing", () => ({ ShareDialog: Nothing }));
vi.mock("@/slices/snapshots", () => ({ VersionHistory: Nothing }));
vi.mock("@/slices/cover", () => ({ CoverBanner: Nothing }));
vi.mock("@/slices/block-selection", () => ({
  BlockSelectionProvider: Pass, SelectionToolbar: Nothing, SelectionKeyboard: Nothing, MarqueeOverlay: Nothing,
}));
vi.mock("@/shared/components/PageHeaderSlot", () => ({ PageHeaderSlot: Nothing }));

import { PageEditor } from "./PageEditor";

afterEach(cleanup);

beforeEach(() => {
  navigate.mockClear();
  state.trashed = false;
  state.page = {
    id: "p1", title: "My page", trashed: false, databaseHostFor: ["db1"],
    blocks: [
      { id: "b1", type: "paragraph", text: "intro" },
      { id: "b2", type: "database", text: "", databaseId: "db1" },
      { id: "b3", type: "h2", text: "notes below the database" },
    ],
  };
});

test.each([false, true])("a page that embeds a database shows all of itself (database trashed: %s)", (trashed) => {
  state.trashed = trashed;
  render(<PageEditor />);
  expect(navigate).not.toHaveBeenCalled();
  for (const t of ["My page", "paragraph:intro", "database:", "h2:notes below the database", "subpages", "comments"]) {
    expect(screen.getByText(t)).toBeTruthy();
  }
});

test("a page whose only block is a database stays put too", () => {
  state.page.blocks = [{ id: "b2", type: "database", text: "", databaseId: "db1" }];
  render(<PageEditor />);
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.getByText("database:")).toBeTruthy();
});
