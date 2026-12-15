/**
 * The one text field a row's labels live in.
 *
 * One label per line, in the order the writer ranked them: the first line is simply the most important label.
 * There is no classification beside it any more — that was the old name for "the first line" and it made a
 * second concept out of a position. There is no API level beside it either: `版本:API21` is a label like any
 * other, and reading one line back out as a typed field only made a second door into the same text.
 *
 * This module is the translation, shared by the panel and the database side so the two cannot drift.
 */

/** Every label line, trimmed, empty ones dropped: what a reader sees as the row's labels. */
export function labelLines(tags: string): string[] {
  return String(tags ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

/** The label text from a list of labels, one per line, blanks dropped. */
export function tagsText(labels: (string | null | undefined)[]): string {
  return labels
    .map((line) => String(line ?? '').trim())
    .filter((line) => line !== '')
    .join('\n')
}
