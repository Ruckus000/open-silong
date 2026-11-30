// wrathnote: P10. Board with lanes: status columns across, one lane per value of
// a second select property (e.g. Owner), so you can see who is working on what.
import { useMemo, useState } from "react";
import {
  DndContext, KeyboardSensor, PointerSensor, pointerWithin, rectIntersection,
  useDroppable, useSensor, useSensors, type DragEndEvent,
} from "@dnd-kit/core";
import { Plus } from "lucide-react";
import { cn } from "@/shared/lib/utils";
import { colorClass } from "@/shared/lib/format";
import { Button } from "@/shared/ui/button";
import type {
  Database, DatabaseViewConfig, Page, Property, PropertyValue, SelectOption,
} from "@/shared/types/domain";
import { useDbAdapter } from "../../lib/useDbAdapter";
import { getVisibleProps } from "../../lib/visibility";
import { QuickCreateDialog } from "../../components/QuickCreateDialog";
import { BoardCard } from "./BoardCard";
import { buildLanes, parseCellId, type LaneCell } from "./lanes";

/** Cards shown per cell before "Show more", so a long Done pile can't push
 *  the next person's lane off the screen. */
const CELL_LIMIT = 3;

interface Props {
  db: Database;
  view: DatabaseViewConfig;
  rows: Page[];
  groupProp: Property;
  laneProp: Property;
  onOpenRow: (id: string) => void;
}

function OptionPill({ option, fallback }: { option?: SelectOption; fallback: string }) {
  return option
    ? <span className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium", colorClass(option.color))}>{option.name}</span>
    : <span className="text-xs text-muted-foreground">{fallback}</span>;
}

export function BoardLanes({ db, view, rows, groupProp, laneProp, onOpenRow }: Props) {
  const { setRowValue } = useDbAdapter();
  const [prefill, setPrefill] = useState<Record<string, PropertyValue> | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor),
  );
  const { columns, lanes } = useMemo(
    () => buildLanes(rows, groupProp, laneProp, {
      columnOrder: view.boardColumnOrder, hideEmpty: view.boardHideEmptyGroups,
    }),
    [rows, groupProp, laneProp, view.boardColumnOrder, view.boardHideEmptyGroups],
  );
  // The lane and column already say these two; don't repeat them on cards.
  const cardProps = useMemo(
    () => getVisibleProps(db, view).filter((p) => p.id !== groupProp.id && p.id !== laneProp.id),
    [db, view, groupProp.id, laneProp.id],
  );
  const colorByProp = view.boardColorByProp
    ? db.properties.find((p) => p.id === view.boardColorByProp)
    : undefined;

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const to = over ? parseCellId(String(over.id)) : null;
    const row = rows.find((r) => r.id === String(active.id));
    if (!to || !row) return;
    // Two writes are safe: Convex runs one client's mutations in order, and the
    // server merges each into the row's current rowProps.
    if ((row.rowProps?.[groupProp.id] ?? null) !== to.column) {
      setRowValue(db.id, row.id, groupProp.id, to.column);
    }
    if ((row.rowProps?.[laneProp.id] ?? null) !== to.lane) {
      setRowValue(db.id, row.id, laneProp.id, to.lane);
    }
  };

  // Equal columns that share the width, scrolling sideways only below 11rem each.
  const grid = { gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` };
  const minWidth = `${columns.length * 11.5 + 1.5}rem`;

  return (
    <DndContext
      sensors={sensors}
      onDragEnd={onDragEnd}
      collisionDetection={(args) => {
        const hits = pointerWithin(args);
        return hits.length > 0 ? hits : rectIntersection(args);
      }}
    >
      <QuickCreateDialog
        db={db} view={view} open={prefill !== null}
        onOpenChange={(o) => { if (!o) setPrefill(null); }}
        prefill={prefill ?? {}} onCreated={onOpenRow} title="Add to board"
      />
      <div className="overflow-x-auto">
        <div style={{ minWidth }}>
          <div className="grid gap-2 border-b border-border px-3 py-2" style={grid}>
            {columns.map((c) => (
              <div key={c.id ?? "none"} className="flex items-center gap-2 px-1">
                <OptionPill option={c.option} fallback={`No ${groupProp.name}`} />
                <span className="text-xs tabular-nums text-muted-foreground">{c.total}</span>
              </div>
            ))}
          </div>
          {lanes.map((lane) => (
            <section
              key={lane.id ?? "none"}
              aria-label={lane.option?.name ?? `No ${laneProp.name}`}
              className="border-b border-border px-3 pb-3 last:border-b-0"
            >
              <div className="sticky left-3 flex w-fit items-center gap-2 px-1 py-2">
                <OptionPill option={lane.option} fallback={`No ${laneProp.name}`} />
                <span className="text-xs tabular-nums text-muted-foreground">
                  {lane.total} {lane.total === 1 ? "card" : "cards"}
                </span>
              </div>
              <div className="grid items-stretch gap-2" style={grid}>
                {lane.cells.map((cell) => (
                  <Cell
                    key={cell.id} cell={cell} db={db} onOpenRow={onOpenRow}
                    colorByProp={colorByProp} cardPropIds={view.boardCardProps} cardProps={cardProps}
                    label={`Add to ${lane.option?.name ?? `No ${laneProp.name}`}`}
                    onAdd={() => setPrefill({ [groupProp.id]: cell.columnId, [laneProp.id]: lane.id })}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </DndContext>
  );
}

function Cell({ cell, db, onOpenRow, colorByProp, cardPropIds, cardProps, label, onAdd }: {
  cell: LaneCell; db: Database; onOpenRow: (id: string) => void; colorByProp?: Property;
  cardPropIds?: string[]; cardProps: Property[]; label: string; onAdd: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: cell.id });
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? cell.rows : cell.rows.slice(0, CELL_LIMIT);
  const extra = cell.rows.length - CELL_LIMIT;
  return (
    <div
      ref={setNodeRef}
      className={cn("group flex min-h-14 min-w-0 flex-col gap-2 rounded-lg bg-muted/40 p-2", isOver && "bg-brand/5 ring-2 ring-brand")}
    >
      {shown.map((r) => (
        <BoardCard
          key={r.id} row={r} db={db} onOpen={() => onOpenRow(r.id)} cardPadding="p-2.5"
          colorByProp={colorByProp} cardPropIds={cardPropIds} viewVisible={cardProps}
        />
      ))}
      {extra > 0 && (
        <Button variant="ghost" size="sm" onClick={() => setExpanded(!expanded)} className="h-7 text-xs font-normal text-muted-foreground">
          {expanded ? "Show less" : `Show ${extra} more`}
        </Button>
      )}
      <Button
        variant="ghost" size="sm" onClick={onAdd} aria-label={label}
        className="mt-auto h-6 text-muted-foreground md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 [&_svg]:size-3"
      >
        <Plus />
      </Button>
    </div>
  );
}
