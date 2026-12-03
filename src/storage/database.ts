import type {
  RootNote,
  ScaleType,
  SoundPresetId,
  VisualPresetId,
} from '@/instrument/InstrumentConfig';
import {
  clampUnit,
  type FingerId,
  type Handedness,
  type PluckSource,
} from '@/instrument/PluckEvent';

export const AIRHARP_DB_NAME = 'airharp-db';
export const AIRHARP_DB_VERSION = 1;
export const RECORDINGS_STORE_NAME = 'recordings';
export const PREFERENCES_STORE_NAME = 'preferences';

export type StorageErrorCode = 'unavailable' | 'quota-exceeded' | 'io-error';

export class StorageError extends Error {
  readonly code: StorageErrorCode;
  override readonly cause?: unknown;

  constructor(code: StorageErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
    this.cause = cause;
  }
}

export interface RecordedPluckEvent {
  readonly id: string;
  readonly offsetMs: number;
  readonly stringId: string;
  readonly note: string;
  readonly frequencyHz: number;
  readonly velocity: number;
  readonly handedness: Handedness;
  readonly fingerId: FingerId;
  readonly confidence: number;
  readonly source: PluckSource;
}

export interface PerformanceRecord {
  readonly id: string;
  readonly name: string;
  readonly createdAtIso: string;
  readonly durationMs: number;
  readonly rootNote: RootNote;
  readonly scale: ScaleType;
  readonly soundPreset: SoundPresetId;
  readonly visualPreset: VisualPresetId;
  readonly stringCount: number;
  readonly events: readonly RecordedPluckEvent[];
  readonly audioBlob?: Blob;
  readonly audioMimeType?: string;
}

interface StoredPreferenceEntry {
  readonly key: string;
  readonly value: unknown;
  readonly updatedAtIso: string;
}

export interface AirharpDatabaseOptions {
  readonly dbName?: string;
  readonly version?: number;
  /**
   * Optional IndexedDB factory override (for tests or in-memory backends).
   * Pass `null` to simulate an environment without IndexedDB.
   */
  readonly idbFactory?: IDBFactory | null;
}

function getDefaultIdbFactory(): IDBFactory | null {
  if (typeof globalThis === 'undefined' || !('indexedDB' in globalThis)) {
    return null;
  }
  const maybeIndexedDb = (globalThis as { indexedDB?: IDBFactory | undefined }).indexedDB;
  return maybeIndexedDb ?? null;
}

function extractErrorName(error: unknown): string {
  if (error instanceof DOMException) {
    return error.name;
  }
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const maybeName = (error as { name?: unknown }).name;
    if (typeof maybeName === 'string') {
      return maybeName;
    }
  }
  return '';
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const maybeMessage = (error as { message?: unknown }).message;
    if (typeof maybeMessage === 'string') {
      return maybeMessage;
    }
  }
  if (typeof error === 'string') {
    return error;
  }
  if (typeof error === 'number' || typeof error === 'boolean') {
    return String(error);
  }
  return 'Unknown storage error';
}

export function classifyStorageError(
  error: unknown,
  fallbackMessage: string,
): StorageError {
  if (error instanceof StorageError) {
    return error;
  }

  const name = extractErrorName(error);
  const message = extractErrorMessage(error);
  const lowerMessage = message.toLowerCase();

  if (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    lowerMessage.includes('quota')
  ) {
    return new StorageError(
      'quota-exceeded',
      'Local storage quota exceeded. Export or delete older performances to free space.',
      error,
    );
  }

  if (
    name === 'SecurityError' ||
    (name === 'InvalidStateError' && lowerMessage.includes('unavailable'))
  ) {
    return new StorageError(
      'unavailable',
      'IndexedDB is unavailable in this browser context.',
      error,
    );
  }

  return new StorageError('io-error', `${fallbackMessage}: ${message}`, error);
}

/**
 * Strips any unexpected fields so camera frames or hand landmarks can never be persisted.
 */
function sanitizeRecordedEvent(event: RecordedPluckEvent): RecordedPluckEvent {
  return {
    id: event.id,
    offsetMs: Number.isFinite(event.offsetMs) ? Math.max(0, event.offsetMs) : 0,
    stringId: event.stringId,
    note: event.note,
    frequencyHz: event.frequencyHz,
    velocity: clampUnit(event.velocity),
    handedness: event.handedness,
    fingerId: event.fingerId,
    confidence: clampUnit(event.confidence),
    source: event.source,
  };
}

function sanitizePerformanceRecord(record: PerformanceRecord): PerformanceRecord {
  const sanitizedEvents = record.events
    .map(sanitizeRecordedEvent)
    .sort((a, b) => a.offsetMs - b.offsetMs);

  const trimmedName = record.name.trim() || 'Untitled Performance';
  const durationMs = Number.isFinite(record.durationMs)
    ? Math.max(0, record.durationMs)
    : 0;

  const baseRecord: PerformanceRecord = {
    id: record.id,
    name: trimmedName,
    createdAtIso: record.createdAtIso,
    durationMs,
    rootNote: record.rootNote,
    scale: record.scale,
    soundPreset: record.soundPreset,
    visualPreset: record.visualPreset,
    stringCount: record.stringCount,
    events: sanitizedEvents,
  };

  if (record.audioBlob !== undefined) {
    return {
      ...baseRecord,
      audioBlob: record.audioBlob,
      ...(record.audioMimeType !== undefined
        ? { audioMimeType: record.audioMimeType }
        : {}),
    };
  }

  return baseRecord;
}

function ensureSchemaStores(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(RECORDINGS_STORE_NAME)) {
    const recordingsStore = db.createObjectStore(RECORDINGS_STORE_NAME, {
      keyPath: 'id',
    });
    recordingsStore.createIndex('createdAtIso', 'createdAtIso', { unique: false });
  }

  if (!db.objectStoreNames.contains(PREFERENCES_STORE_NAME)) {
    db.createObjectStore(PREFERENCES_STORE_NAME, { keyPath: 'key' });
  }
}

export class AirharpDatabase {
  private readonly dbName: string;
  private readonly version: number;
  private readonly idbFactory: IDBFactory | null;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private openedDb: IDBDatabase | null = null;

  constructor(options: AirharpDatabaseOptions = {}) {
    this.dbName = options.dbName ?? AIRHARP_DB_NAME;
    this.version = options.version ?? AIRHARP_DB_VERSION;
    this.idbFactory =
      options.idbFactory === undefined ? getDefaultIdbFactory() : options.idbFactory;
  }

  get isAvailable(): boolean {
    return this.idbFactory !== null;
  }

  private openDatabase(): Promise<IDBDatabase> {
    if (this.openedDb) {
      return Promise.resolve(this.openedDb);
    }
    if (this.dbPromise) {
      return this.dbPromise;
    }

    if (!this.idbFactory) {
      return Promise.reject(
        new StorageError(
          'unavailable',
          'IndexedDB is unavailable in this browser environment.',
        ),
      );
    }

    const factory = this.idbFactory;

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = factory.open(this.dbName, this.version);
      } catch (error: unknown) {
        this.dbPromise = null;
        reject(classifyStorageError(error, 'Failed to open IndexedDB'));
        return;
      }

      request.onupgradeneeded = () => {
        try {
          ensureSchemaStores(request.result);
        } catch (error: unknown) {
          reject(classifyStorageError(error, 'Failed to initialize IndexedDB schema'));
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        this.openedDb = db;
        db.onversionchange = () => {
          db.close();
          if (this.openedDb === db) {
            this.openedDb = null;
            this.dbPromise = null;
          }
        };
        resolve(db);
      };

      request.onerror = () => {
        this.dbPromise = null;
        reject(classifyStorageError(request.error, 'Failed to open IndexedDB'));
      };

      request.onblocked = () => {
        this.dbPromise = null;
        reject(
          new StorageError(
            'io-error',
            'IndexedDB upgrade is blocked by another open tab.',
          ),
        );
      };
    });

    return this.dbPromise;
  }

  private async withStore<T>(
    storeName: string,
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => Promise<T>,
  ): Promise<T> {
    const db = await this.openDatabase();

    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(storeName, mode);
    } catch (error: unknown) {
      throw classifyStorageError(error, `Failed to start ${mode} transaction`);
    }

    const txDone = new Promise<void>((resolveTx, rejectTx) => {
      transaction.oncomplete = () => {
        resolveTx();
      };
      transaction.onerror = () => {
        rejectTx(
          classifyStorageError(
            transaction.error,
            `IndexedDB transaction failed on "${storeName}"`,
          ),
        );
      };
      transaction.onabort = () => {
        rejectTx(
          classifyStorageError(
            transaction.error,
            `IndexedDB transaction aborted on "${storeName}"`,
          ),
        );
      };
    });

    try {
      const store = transaction.objectStore(storeName);
      const operationPromise = run(store);
      const [result] = await Promise.all([operationPromise, txDone]);
      return result;
    } catch (error: unknown) {
      throw classifyStorageError(error, `IndexedDB operation failed on "${storeName}"`);
    }
  }

  async listRecordings(): Promise<PerformanceRecord[]> {
    return this.withStore(RECORDINGS_STORE_NAME, 'readonly', (store) => {
      return requestToPromise<PerformanceRecord[]>(
        store.getAll() as IDBRequest<PerformanceRecord[]>,
      ).then((records) =>
        records
          .map(sanitizePerformanceRecord)
          .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso)),
      );
    });
  }

  async getRecording(id: string): Promise<PerformanceRecord | null> {
    if (!id.trim()) {
      return null;
    }
    return this.withStore(RECORDINGS_STORE_NAME, 'readonly', (store) => {
      return requestToPromise<PerformanceRecord | undefined>(
        store.get(id) as IDBRequest<PerformanceRecord | undefined>,
      ).then((record) => (record ? sanitizePerformanceRecord(record) : null));
    });
  }

  async saveRecording(record: PerformanceRecord): Promise<PerformanceRecord> {
    if (!record.id.trim()) {
      throw new StorageError('io-error', 'PerformanceRecord requires a non-empty id.');
    }

    const sanitized = sanitizePerformanceRecord(record);

    await this.withStore(RECORDINGS_STORE_NAME, 'readwrite', (store) => {
      return requestToPromise(store.put(sanitized));
    });

    return sanitized;
  }

  async renameRecording(id: string, name: string): Promise<PerformanceRecord> {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new StorageError('io-error', 'Recording name cannot be empty.');
    }

    return this.withStore(RECORDINGS_STORE_NAME, 'readwrite', async (store) => {
      const existing = await requestToPromise<PerformanceRecord | undefined>(
        store.get(id) as IDBRequest<PerformanceRecord | undefined>,
      );
      if (!existing) {
        throw new StorageError('io-error', `Recording "${id}" was not found.`);
      }

      const updated: PerformanceRecord = {
        ...sanitizePerformanceRecord(existing),
        name: trimmedName,
      };
      await requestToPromise(store.put(updated));
      return updated;
    });
  }

  async deleteRecording(id: string): Promise<void> {
    if (!id.trim()) {
      return;
    }
    await this.withStore(RECORDINGS_STORE_NAME, 'readwrite', (store) => {
      return requestToPromise(store.delete(id));
    });
  }

  async getPreference<T = unknown>(key: string): Promise<T | null> {
    if (!key.trim()) {
      return null;
    }

    return this.withStore(PREFERENCES_STORE_NAME, 'readonly', (store) => {
      return requestToPromise<StoredPreferenceEntry | undefined>(
        store.get(key) as IDBRequest<StoredPreferenceEntry | undefined>,
      ).then((entry) => (entry ? (entry.value as T) : null));
    });
  }

  async setPreference(key: string, value: unknown): Promise<void> {
    if (!key.trim()) {
      throw new StorageError('io-error', 'Preference key cannot be empty.');
    }

    const entry: StoredPreferenceEntry = {
      key,
      value,
      updatedAtIso: new Date().toISOString(),
    };

    await this.withStore(PREFERENCES_STORE_NAME, 'readwrite', (store) => {
      return requestToPromise(store.put(entry));
    });
  }

  async deletePreference(key: string): Promise<void> {
    if (!key.trim()) {
      return;
    }
    await this.withStore(PREFERENCES_STORE_NAME, 'readwrite', (store) => {
      return requestToPromise(store.delete(key));
    });
  }

  close(): void {
    if (this.openedDb) {
      this.openedDb.close();
      this.openedDb = null;
    }
    this.dbPromise = null;
  }
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(classifyStorageError(request.error, 'IndexedDB request failed'));
    };
  });
}

export interface MemoryIdbFactoryOptions {
  readonly simulateQuotaExceededOnPut?: boolean;
  readonly simulateOpenError?: Error | DOMException;
}

/**
 * Lightweight in-memory IDBFactory implementation for unit tests in jsdom/Node
 * where native `indexedDB` is absent or needs deterministic error simulation.
 */
export function createMemoryIdbFactory(
  options: MemoryIdbFactoryOptions = {},
): IDBFactory {
  interface StoreData {
    keyPath: string;
    records: Map<string, unknown>;
    indices: Set<string>;
  }

  const databases = new Map<
    string,
    { version: number; stores: Map<string, StoreData> }
  >();

  const makeDomStringList = (names: string[]): DOMStringList => {
    const list = {
      length: names.length,
      contains: (name: string) => names.includes(name),
      item: (index: number) => names[index] ?? null,
      [Symbol.iterator]: () => names[Symbol.iterator](),
    };
    return list;
  };

  const factory = {
    open(name: string, version = 1): IDBOpenDBRequest {
      const openReq: Record<string, unknown> = {
        error: null,
        result: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };

      queueMicrotask(() => {
        if (options.simulateOpenError) {
          openReq.error = options.simulateOpenError;
          const onerror = openReq.onerror as ((ev: Event) => void) | null;
          onerror?.(new Event('error'));
          return;
        }

        let dbEntry = databases.get(name);
        const isUpgrade = !dbEntry || dbEntry.version < version;
        if (!dbEntry) {
          dbEntry = { version, stores: new Map() };
          databases.set(name, dbEntry);
        } else if (version > dbEntry.version) {
          dbEntry.version = version;
        }

        const currentDbEntry = dbEntry;

        const dbInstance: Record<string, unknown> = {
          name,
          version: currentDbEntry.version,
          get objectStoreNames() {
            return makeDomStringList([...currentDbEntry.stores.keys()]);
          },
          createObjectStore(storeName: string, storeOptions?: IDBObjectStoreParameters) {
            const keyPath =
              typeof storeOptions?.keyPath === 'string' ? storeOptions.keyPath : 'id';
            const storeData: StoreData = {
              keyPath,
              records: new Map(),
              indices: new Set(),
            };
            currentDbEntry.stores.set(storeName, storeData);
            return {
              createIndex(indexName: string) {
                storeData.indices.add(indexName);
                return {};
              },
            };
          },
          transaction(storeName: string) {
            const storeData = currentDbEntry.stores.get(storeName);
            if (!storeData) {
              throw new DOMException(
                `Object store "${storeName}" does not exist`,
                'NotFoundError',
              );
            }

            let pendingRequests = 0;
            let txSettled = false;

            const scheduleCompleteCheck = () => {
              queueMicrotask(() => {
                if (!txSettled && pendingRequests === 0) {
                  txSettled = true;
                  const oncomplete = tx.oncomplete as ((ev: Event) => void) | null;
                  oncomplete?.(new Event('complete'));
                }
              });
            };

            const tx: Record<string, unknown> = {
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore() {
                const makeRequest = (execute: () => unknown): IDBRequest => {
                  pendingRequests += 1;
                  const req: Record<string, unknown> = {
                    error: null,
                    result: undefined,
                    onsuccess: null,
                    onerror: null,
                  };
                  queueMicrotask(() => {
                    try {
                      req.result = execute();
                      const onsuccess = req.onsuccess as ((ev: Event) => void) | null;
                      onsuccess?.(new Event('success'));
                      pendingRequests -= 1;
                      scheduleCompleteCheck();
                    } catch (err: unknown) {
                      pendingRequests -= 1;
                      txSettled = true;
                      req.error = err;
                      tx.error = err;
                      const onerror = req.onerror as ((ev: Event) => void) | null;
                      onerror?.(new Event('error'));
                      const txOnError = tx.onerror as ((ev: Event) => void) | null;
                      txOnError?.(new Event('error'));
                    }
                  });
                  return req as unknown as IDBRequest;
                };

                const serializeIdbKey = (key: IDBValidKey): string =>
                  typeof key === 'string' || typeof key === 'number'
                    ? String(key)
                    : JSON.stringify(key);

                return {
                  getAll: () => makeRequest(() => [...storeData.records.values()]),
                  get: (key: IDBValidKey) =>
                    makeRequest(() => storeData.records.get(serializeIdbKey(key))),
                  put: (value: Record<string, unknown>) =>
                    makeRequest(() => {
                      if (options.simulateQuotaExceededOnPut) {
                        throw new DOMException(
                          'Simulated storage quota exceeded',
                          'QuotaExceededError',
                        );
                      }
                      const rawKey = value[storeData.keyPath];
                      const key =
                        typeof rawKey === 'string' || typeof rawKey === 'number'
                          ? String(rawKey)
                          : '';
                      storeData.records.set(key, value);
                      return key;
                    }),
                  delete: (key: IDBValidKey) =>
                    makeRequest(() => {
                      storeData.records.delete(serializeIdbKey(key));
                      return undefined;
                    }),
                };
              },
            };

            return tx as unknown as IDBTransaction;
          },
          close: () => undefined,
          onversionchange: null,
        };

        openReq.result = dbInstance;

        if (isUpgrade) {
          const onupgradeneeded = openReq.onupgradeneeded as
            ((ev: IDBVersionChangeEvent) => void) | null;
          onupgradeneeded?.(new Event('upgradeneeded') as IDBVersionChangeEvent);
        }

        const onsuccess = openReq.onsuccess as ((ev: Event) => void) | null;
        onsuccess?.(new Event('success'));
      });

      return openReq as unknown as IDBOpenDBRequest;
    },
    cmp: (a: unknown, b: unknown) => (a === b ? 0 : String(a) < String(b) ? -1 : 1),
    databases: () => Promise.resolve([]),
    deleteDatabase: () => ({}) as IDBOpenDBRequest,
  };

  return factory;
}
