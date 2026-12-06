// wrathnote: P15. Reads the text Hevy's "copy workout" puts on the clipboard:
//
//   Push Day                              <- title, optional
//   Thursday, Oct 22, 2026 at 7:30pm      <- required
//   Short on time today                   <- description, optional
//
//   Bench Press (Barbell)
//   "RIR: 2/1"                            <- note, may span lines
//   Set 1: 135 lbs x 8
//
//   @hevyapp
//   https://hevy.com/workout/abc123
//
// Anything without the date line and at least one set or a Hevy link is
// left to the normal paste.

export interface HevyExercise {
  name: string;
  note?: string;
  sets: string[];
}

export interface HevyWorkout {
  title?: string;
  /** YYYY-MM-DD */
  date: string;
  /** As Hevy wrote it, e.g. "7:30pm" or "18:05". */
  start: string;
  description: string[];
  exercises: HevyExercise[];
  link?: string;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATE_LINE =
  /^(?:mon|tues|wednes|thurs|fri|satur|sun)day,\s+([a-z]{3,9})\s+(\d{1,2}),\s+(\d{4})\s+at\s+(\d{1,2}:\d{2}(?:\s?[ap]m)?)$/i;
const SET_LINE = /^set\s+\d+\s*:/i;
const HEVY_LINK = /^https?:\/\/(?:www\.)?hevy\.com\/\S+$/i;
/** A paragraph of its own longer than this many words reads as a sentence,
 *  not an exercise name. */
const MAX_NAME_WORDS = 5;

function parseDateLine(line: string): { date: string; start: string } | null {
  const m = DATE_LINE.exec(line);
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
  const day = Number(m[2]);
  const year = Number(m[3]);
  if (month < 0) return null;
  const check = new Date(Date.UTC(year, month, day));
  if (check.getUTCMonth() !== month || check.getUTCDate() !== day) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return { date: `${year}-${pad(month + 1)}-${pad(day)}`, start: m[4].replace(/\s+/g, "") };
}

function joinNote(lines: string[]): string {
  return lines.reduce((acc, line) => {
    if (!acc) return line;
    return /[.!?:;,]$/.test(acc) ? `${acc} ${line}` : `${acc}. ${line}`;
  }, "");
}

const formatSet = (line: string) => line.replace(/\s+x\s+(?=\d)/gi, " × ");

export function parseHevyWorkout(text: string): HevyWorkout | null {
  if (!text) return null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/ /g, " ").trim());
  const dateAt = lines.findIndex((l) => DATE_LINE.test(l));
  if (dateAt < 0) return null;
  const when = parseDateLine(lines[dateAt]);
  if (!when) return null;

  const before = lines.slice(0, dateAt).filter(Boolean);
  const workout: HevyWorkout = {
    ...(before.length ? { title: before[before.length - 1] } : {}),
    ...when,
    description: [],
    exercises: [],
  };

  let i = dateAt + 1;
  // Lines right under the date line, before the first blank, describe the workout.
  for (; i < lines.length && lines[i]; i++) workout.description.push(lines[i]);

  let current: HevyExercise | null = null;
  let noteLines: string[] | null = null;
  const closeNote = () => {
    if (current && noteLines) current.note = joinNote(noteLines.filter(Boolean));
    noteLines = null;
  };

  for (; i < lines.length; i++) {
    const line = lines[i];
    if (noteLines) {
      const end = line.endsWith('"');
      noteLines.push(end ? line.slice(0, -1).trim() : line);
      if (end) closeNote();
      continue;
    }
    if (!line) { current = null; continue; }
    if (line.toLowerCase() === "@hevyapp") continue;
    if (HEVY_LINK.test(line)) { workout.link = line; continue; }
    if (SET_LINE.test(line)) {
      if (current) current.sets.push(formatSet(line));
      continue;
    }
    if (line.startsWith('"') && current && !current.note && !current.sets.length) {
      const body = line.slice(1);
      if (body.endsWith('"')) { noteLines = [body.slice(0, -1).trim()]; closeNote(); }
      else noteLines = [body.trim()];
      continue;
    }
    current = { name: line, sets: [] };
    workout.exercises.push(current);
  }
  closeNote();

  // A lone paragraph that reads like a sentence was a remark, not an exercise.
  workout.exercises = workout.exercises.filter((ex) => {
    const remark = !ex.sets.length && !ex.note && ex.name.split(/\s+/).length > MAX_NAME_WORDS;
    if (remark) workout.description.push(ex.name);
    return !remark;
  });

  const hasSets = workout.exercises.some((ex) => ex.sets.length > 0);
  return hasSets || workout.link ? workout : null;
}
