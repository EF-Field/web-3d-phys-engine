// What a recording can be written as, apart from the encoders (sinks.ts), so that the panel
// can list and describe the formats without loading them.

/** A container and codec a recording can be written as. */
export type ExportFormat = 'mp4-h264' | 'webm-vp9' | 'webm-vp9-alpha' | 'png-sequence';

export interface ExportFormatInfo {
  id: ExportFormat;
  /** Whether it keeps the picture's alpha */
  alpha: boolean;
  extension: string;
}

export const EXPORT_FORMATS: readonly ExportFormatInfo[] = [
  { id: 'mp4-h264', alpha: false, extension: 'mp4' },
  { id: 'webm-vp9', alpha: false, extension: 'webm' },
  { id: 'webm-vp9-alpha', alpha: true, extension: 'webm' },
  { id: 'png-sequence', alpha: true, extension: 'png' },
];

export function exportFormatInfo(id: ExportFormat): ExportFormatInfo {
  return EXPORT_FORMATS.find((format) => format.id === id)!;
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
