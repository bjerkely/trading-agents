/** Resolve the chart session where a dated marker should be drawn. */
export function markerSession(
  points: Array<{ d: string }>,
  noteDate?: string | null,
): string | null {
  if (!points.length) return null;
  const last = points[points.length - 1].d;
  const date = String(noteDate || '').slice(0, 10);
  if (!date) return last;
  const first = points[0].d;
  if (date < first || date > last) return null;
  const exact = points.find((point) => point.d === date);
  if (exact) return exact.d;
  const next = points.find((point) => point.d > date);
  if (next) return next.d;
  for (let index = points.length - 1; index >= 0; index -= 1) {
    if (points[index].d < date) return points[index].d;
  }
  return null;
}
