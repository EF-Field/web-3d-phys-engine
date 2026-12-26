/** How far the files of a set have come: those ready to draw, and the bytes fetched for them. */
export interface SetProgress {
  done: number;
  total: number;
  loadedBytes: number;
  totalBytes: number;
}

/** Fetching and making ready count half each: the last files arrive well before they can be drawn. */
export function setLoadFraction({ done, total, loadedBytes, totalBytes }: SetProgress): number {
  const fetched = totalBytes > 0 ? Math.min(1, loadedBytes / totalBytes) : 1;
  const ready = total > 0 ? done / total : 1;
  return (fetched + ready) / 2;
}
