// Where a workbench keeps what the user tuned: the browser's storage under a key of the stage's
// choosing, and JSON files the user saves and opens. The shape of what is kept is the caller's.

/** The value stored under `key`, or undefined when there is none or it does not parse. */
export function readStored<T>(key: string): T | undefined {
  try {
    const stored = localStorage.getItem(key);
    return stored ? (JSON.parse(stored) as T) : undefined;
  } catch (error) {
    console.warn(`[workbench] Ignoring unreadable stored ${key}:`, error);
    return undefined;
  }
}

export function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn(`[workbench] Failed to store ${key}:`, error);
  }
}

export function forgetStored(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // A storage the page may not touch holds nothing of ours either
  }
}

/** Saves `value` as a JSON file the browser downloads under `fileName`. */
export function downloadJson(fileName: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** Lets the user pick a JSON file and hands its parsed content to `onOpened`. */
export function openJson<T>(onOpened: (value: T) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      onOpened(JSON.parse(await file.text()) as T);
    } catch (error) {
      console.error(`[workbench] Failed to open ${file.name}:`, error);
    }
  };
  input.click();
}
