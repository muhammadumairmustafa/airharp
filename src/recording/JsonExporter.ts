import type { PerformanceRecord, RecordedPluckEvent } from '@/storage/database';

export const JSON_EXPORT_SCHEMA_VERSION = 1;

export interface ExportedPerformanceJson {
  readonly schemaVersion: number;
  readonly exportedAtIso: string;
  readonly id: string;
  readonly name: string;
  readonly createdAtIso: string;
  readonly durationMs: number;
  readonly rootNote: PerformanceRecord['rootNote'];
  readonly scale: PerformanceRecord['scale'];
  readonly soundPreset: PerformanceRecord['soundPreset'];
  readonly visualPreset: PerformanceRecord['visualPreset'];
  readonly stringCount: number;
  readonly hasAudioCapture: boolean;
  readonly audioMimeType?: string;
  readonly events: readonly RecordedPluckEvent[];
}

export interface JsonExportOptions {
  readonly pretty?: boolean;
  readonly exportedAtIso?: string;
}

export interface JsonExportResult {
  readonly json: string;
  readonly blob: Blob;
  readonly filename: string;
  readonly payload: ExportedPerformanceJson;
}

export interface TriggerBlobDownloadOptions {
  /**
   * Delay in ms before calling `URL.revokeObjectURL`. Defaults to `100`.
   * Set to `0` to revoke synchronously after click dispatch.
   */
  readonly revokeDelayMs?: number;
}

export function buildExportFilename(name: string, extension: string): string {
  const cleanExt = extension.replace(/^\.+/, '').toLowerCase() || 'bin';
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const base = slug || 'airharp-performance';
  return base.startsWith('airharp')
    ? `${base}.${cleanExt}`
    : `airharp-${base}.${cleanExt}`;
}

export function exportPerformanceJson(
  record: PerformanceRecord,
  options: JsonExportOptions = {},
): JsonExportResult {
  const pretty = options.pretty ?? true;
  const payload: ExportedPerformanceJson = {
    schemaVersion: JSON_EXPORT_SCHEMA_VERSION,
    exportedAtIso: options.exportedAtIso ?? new Date().toISOString(),
    id: record.id,
    name: record.name,
    createdAtIso: record.createdAtIso,
    durationMs: record.durationMs,
    rootNote: record.rootNote,
    scale: record.scale,
    soundPreset: record.soundPreset,
    visualPreset: record.visualPreset,
    stringCount: record.stringCount,
    hasAudioCapture: record.audioBlob !== undefined,
    ...(record.audioMimeType !== undefined
      ? { audioMimeType: record.audioMimeType }
      : {}),
    events: record.events.map((event) => ({
      id: event.id,
      offsetMs: event.offsetMs,
      stringId: event.stringId,
      note: event.note,
      frequencyHz: event.frequencyHz,
      velocity: event.velocity,
      handedness: event.handedness,
      fingerId: event.fingerId,
      confidence: event.confidence,
      source: event.source,
    })),
  };

  const json = pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const filename = buildExportFilename(record.name, 'json');

  return {
    json,
    blob,
    filename,
    payload,
  };
}

/**
 * Triggers a browser file download from a `Blob` and revokes the temporary
 * object URL after dispatch so memory is not leaked.
 */
export function triggerBlobDownload(
  blob: Blob,
  filename: string,
  options: TriggerBlobDownloadOptions = {},
): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof URL.revokeObjectURL !== 'function'
  ) {
    throw new Error('Blob download is unavailable in this environment.');
  }

  const safeFilename = filename.trim() || 'airharp-export';
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = safeFilename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';

  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    const revokeDelayMs = options.revokeDelayMs ?? 100;
    if (revokeDelayMs <= 0) {
      URL.revokeObjectURL(objectUrl);
    } else {
      setTimeout(() => {
        URL.revokeObjectURL(objectUrl);
      }, revokeDelayMs);
    }
  }
}
