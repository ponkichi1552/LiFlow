import { v1 } from 'firebase-admin/firestore';

const page = { autoPaginate: false, timeout: 4000, retry: null };
const MAX_DEPTH = 10;

/** List missing intermediate documents as well, so pre-existing orphans can be erased. */
export function createAccountDeletionTree(projectId, client = new v1.FirestoreClient()) {
  const prefix = `projects/${projectId}/databases/(default)/documents/`;
  async function collectLeaves(path, leaves, budget, depth) {
    if (++budget.calls > 36 || depth > MAX_DEPTH) throw new Error('Retirement document tree exceeds its traversal limits');
    const parent = prefix + path;
    const [collectionIds, nextCollections] = await client.listCollectionIds({ parent, pageSize: 1 }, page);
    if (!collectionIds.length) {
      if (nextCollections) throw new Error('Incomplete retirement collection listing');
      leaves.push(path);
      return;
    }
    const collectionId = collectionIds[0];
    if (typeof collectionId !== 'string' || !collectionId || collectionId.includes('/')) throw new Error('Invalid retirement collection');
    const [documents] = await client.listDocuments({ parent, collectionId, showMissing: true, pageSize: 8,
      mask: { fieldPaths: [] } }, page);
    if (!documents.length) throw new Error('Incomplete retirement document listing');
    for (const document of documents) {
      const childPrefix = `${parent}/${collectionId}/`;
      if (typeof document.name !== 'string' || !document.name.startsWith(childPrefix)
        || !document.name.slice(childPrefix.length) || document.name.slice(childPrefix.length).includes('/')) throw new Error('Invalid retirement document scope');
      await collectLeaves(document.name.slice(prefix.length), leaves, budget, depth + 1);
      if (leaves.length >= 8 || budget.calls >= 16) return;
    }
  }
  return {
    async leafPaths(path) {
      const leaves = [];
      await collectLeaves(path, leaves, { calls: 0 }, 0);
      return leaves;
    },
    close: () => client.close(),
  };
}
