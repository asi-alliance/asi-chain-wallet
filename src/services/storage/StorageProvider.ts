import { StorageAdapter, StorageStatus } from './types';
import { IndexedDBAdapter } from './IndexedDBAdapter';
import { checkIndexedDBAvailability } from './storageCheck';

const STORAGE_NOT_SUPPORTED_MESSAGE = 'storage is not supported';

export class StorageProvider {
  private static adapter: StorageAdapter | null = null;
  private static status: StorageStatus = StorageStatus.Pending;
  private static initPromise: Promise<void> | null = null;

  static async init(onBlocked: () => void): Promise<StorageStatus> {
    if (this.initPromise) {
      await this.initPromise;
      return this.status;
    }

    this.initPromise = this.performInit(onBlocked);
    await this.initPromise;
    return this.status;
  }

  static getAdapter(): StorageAdapter | null {
    return this.adapter;
  }

  private static async performInit(onBlocked: () => void): Promise<void> {
    const availability = await checkIndexedDBAvailability();

    if (availability === StorageStatus.Unavailable) {
      this.status = StorageStatus.Unavailable;
      this.adapter = null;
      console.warn(`[StorageProvider] ${STORAGE_NOT_SUPPORTED_MESSAGE}`);
      return;
    }

    try {
      const adapter = IndexedDBAdapter.create(onBlocked);
      await adapter.ready();
      this.adapter = adapter;
      this.status = StorageStatus.Available;
    } catch (error: unknown) {
      this.status = StorageStatus.Unavailable;
      this.adapter = null;
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[StorageProvider] ${STORAGE_NOT_SUPPORTED_MESSAGE}: ${message}`);
    }
  }
}
