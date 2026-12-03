import type { SQLiteDatabase } from 'expo-sqlite';

export { supportsSeparateSqliteConnection } from './isolated-transaction.ts';

/** A native WAL reader sees committed data even while the planner is writing. */
export async function withReadOnlySqliteConnection<T>(database: SQLiteDatabase, read: (connection: SQLiteDatabase) => Promise<T>): Promise<T> {
  let result!: T;
  await database.withExclusiveTransactionAsync(async connection => {
    await connection.execAsync('PRAGMA query_only=ON');
    result = await read(connection);
  });
  return result;
}
