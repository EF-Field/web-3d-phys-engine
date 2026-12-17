/**
 * Milliseconds each label's passes add to a frame, from the passes' begin and end times (ns,
 * `times[2i]` and `times[2i + 1]` of pass i), summed by label.
 *
 * A pass's own end less its begin is no measure of it: a GPU that bins geometry ahead of shading
 * (Apple's) begins a pass while those before it still shade, so a late pass's span holds its
 * wait for them, and a chain of small passes counts the same wait once each. What a pass adds is
 * how far its end moves past everything that ended before it. The shares add up to the frame
 * less the time no timed pass ran.
 */
export function passTimes(labels: readonly string[], times: BigInt64Array): Map<string, number> {
  const order = labels.map((_, i) => i);
  order.sort((a, b) => Number(times[a * 2 + 1] - times[b * 2 + 1]));
  const added = new Map<string, number>();
  let reached: bigint | undefined;
  for (const i of order) {
    const begin = times[i * 2];
    const end = times[i * 2 + 1];
    const from = reached !== undefined && reached > begin ? reached : begin;
    const ns = end > from ? end - from : 0n;
    added.set(labels[i], (added.get(labels[i]) ?? 0) + Number(ns) / 1e6);
    if (reached === undefined || end > reached) reached = end;
  }
  return added;
}
