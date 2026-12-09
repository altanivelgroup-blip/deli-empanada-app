import {
  collection,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  writeBatch,
  type DocumentData,
  type Firestore,
  type WriteBatch,
} from 'firebase/firestore';

const ORDERS_ARCHIVE_COLLECTION = 'orders_archive';
const CONTROL_COLLECTION = 'system_control';
const BASELINE_RESET_DOC_ID = 'production_baseline_reset_2026_06_07';
const ARCHIVE_REASON = 'production_baseline_reset';
const BATCH_WRITE_LIMIT = 450;

const ACTIVE_COLLECTIONS_TO_RESET = [
  'pedidos',
  'orders',
  'ventas_historicas',
  'estadisticas_agregadas',
] as const;

type ResetSourceCollection = typeof ACTIVE_COLLECTIONS_TO_RESET[number];
type ResetStatus = 'completed' | 'already_completed' | 'unavailable';

export interface ProductionBaselineResetResult {
  status: ResetStatus;
  archivedCounts: Partial<Record<ResetSourceCollection, number>>;
  deletedCounts: Partial<Record<ResetSourceCollection, number>>;
}

let productionBaselineResetPromise: Promise<ProductionBaselineResetResult> | null = null;

const emptyResetResult = (status: ResetStatus): ProductionBaselineResetResult => ({
  status,
  archivedCounts: {},
  deletedCounts: {},
});

const getArchiveDocumentId = (sourceCollection: ResetSourceCollection, sourceDocumentId: string): string => {
  return `${sourceCollection}_${sourceDocumentId}`.replace(/[\/]/g, '_');
};

const commitBatchIfNeeded = async (database: Firestore, batchState: { batch: WriteBatch; operations: number }): Promise<void> => {
  if (batchState.operations < BATCH_WRITE_LIMIT) return;
  await batchState.batch.commit();
  batchState.batch = writeBatch(database);
  batchState.operations = 0;
};

const archiveAndDeleteCollection = async (
  database: Firestore,
  sourceCollection: ResetSourceCollection,
  archiveRunId: string,
): Promise<{ archived: number; deleted: number }> => {
  const snapshot = await getDocs(collection(database, sourceCollection));
  if (snapshot.empty) return { archived: 0, deleted: 0 };

  const batchState = {
    batch: writeBatch(database),
    operations: 0,
  };

  let archived = 0;
  let deleted = 0;

  for (const sourceDoc of snapshot.docs) {
    const archiveRef = doc(
      database,
      ORDERS_ARCHIVE_COLLECTION,
      getArchiveDocumentId(sourceCollection, sourceDoc.id),
    );

    batchState.batch.set(archiveRef, {
      ...sourceDoc.data(),
      archiveReason: ARCHIVE_REASON,
      archiveRunId,
      archivedAt: serverTimestamp(),
      sourceCollection,
      sourceDocumentId: sourceDoc.id,
    }, { merge: true });
    batchState.operations += 1;
    archived += 1;
    await commitBatchIfNeeded(database, batchState);

    batchState.batch.delete(sourceDoc.ref);
    batchState.operations += 1;
    deleted += 1;
    await commitBatchIfNeeded(database, batchState);
  }

  if (batchState.operations > 0) {
    await batchState.batch.commit();
  }

  return { archived, deleted };
};

/**
 * Archives pre-launch data into orders_archive and clears active order/stat collections once.
 */
export const archiveAndResetProductionBaseline = async (
  database: Firestore | null,
): Promise<ProductionBaselineResetResult> => {
  if (!database) return emptyResetResult('unavailable');

  const controlRef = doc(database, CONTROL_COLLECTION, BASELINE_RESET_DOC_ID);
  const existingControl = await getDoc(controlRef);
  if (existingControl.exists() && existingControl.data()?.status === 'completed') {
    return emptyResetResult('already_completed');
  }

  const archiveRunId = `${BASELINE_RESET_DOC_ID}_${Date.now()}`;
  await setDoc(controlRef, {
    archiveReason: ARCHIVE_REASON,
    archiveRunId,
    status: 'in_progress',
    startedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }, { merge: true });

  const result: ProductionBaselineResetResult = emptyResetResult('completed');

  try {
    for (const sourceCollection of ACTIVE_COLLECTIONS_TO_RESET) {
      const collectionResult = await archiveAndDeleteCollection(database, sourceCollection, archiveRunId);
      result.archivedCounts[sourceCollection] = collectionResult.archived;
      result.deletedCounts[sourceCollection] = collectionResult.deleted;
    }

    await setDoc(controlRef, {
      archiveReason: ARCHIVE_REASON,
      archiveRunId,
      archivedCounts: result.archivedCounts,
      completedAt: serverTimestamp(),
      deletedCounts: result.deletedCounts,
      status: 'completed',
      updatedAt: serverTimestamp(),
    }, { merge: true });

    return result;
  } catch (error) {
    await setDoc(controlRef, {
      archiveReason: ARCHIVE_REASON,
      archiveRunId,
      errorMessage: error instanceof Error ? error.message : 'Unknown production baseline reset error',
      failedAt: serverTimestamp(),
      status: 'failed',
      updatedAt: serverTimestamp(),
    }, { merge: true });
    throw error;
  }
};

/**
 * Shares one in-flight production baseline reset across screens/listeners.
 */
export const ensureProductionBaselineReset = (
  database: Firestore | null,
): Promise<ProductionBaselineResetResult> => {
  if (!database) return Promise.resolve(emptyResetResult('unavailable'));
  if (!productionBaselineResetPromise) {
    productionBaselineResetPromise = archiveAndResetProductionBaseline(database);
  }
  return productionBaselineResetPromise;
};
