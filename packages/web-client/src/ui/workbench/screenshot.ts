export type ScreenshotOutcome = 'saved' | 'shared' | 'cancelled' | 'failed';

/**
 * Saves the scene canvas as `<name>-<time>.png`. `share` hands it to the system share sheet where
 * there is one for files (a phone, where a download lands nowhere the user looks), else
 * downloads it.
 */
export function captureScene(
  name: string,
  { share = false }: { share?: boolean } = {},
): Promise<ScreenshotOutcome> {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-scene-surface]');
  if (!canvas) {
    console.warn('[workbench] no scene canvas to capture');
    return Promise.resolve('failed');
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `${name}-${stamp}.png`;
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        console.warn('[workbench] the canvas gave no image');
        resolve('failed');
        return;
      }
      const file = new File([blob], fileName, { type: 'image/png' });
      if (share && navigator.canShare?.({ files: [file] })) {
        // Refused once the press is too long ago for the browser to count it a gesture: then the
        // image is downloaded instead. A share the user cancels is an AbortError and ends there.
        navigator.share({ files: [file] }).then(
          () => resolve('shared'),
          (error: unknown) => {
            if (error instanceof DOMException && error.name === 'AbortError') {
              resolve('cancelled');
              return;
            }
            downloadBlob(blob, fileName);
            resolve('saved');
          },
        );
        return;
      }
      downloadBlob(blob, fileName);
      resolve('saved');
    }, 'image/png');
  });
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}
