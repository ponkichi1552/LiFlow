import type { SQLiteDatabase } from 'expo-sqlite';
import { PERSONAL_HOUSEHOLD_ID } from '../../domain/chores/cycle-policy.ts';
import { applianceCategoryOptions } from '../../features/appliance-care/categories.ts';
import { applianceDisplayName } from '../../features/appliance-care/display-name.ts';
import type { ApplianceLibraryItem } from '../../features/appliance-care/appliance-library';
import { supportsSeparateSqliteConnection, withReadOnlySqliteConnection } from './read-only-connection.ts';

const explicitCategories = applianceCategoryOptions.filter(option => option.value !== 'other_appliance')
  .flatMap(option => [option.value, option.label]);

/** Read only the saved list. A planner recomputation or PDF read cannot hold up this display. */
export async function readPersonalApplianceLibrary(database: SQLiteDatabase, viewer: string | null): Promise<ApplianceLibraryItem[]> {
  const read = async (connection: SQLiteDatabase) => {
    const rows = await connection.getAllAsync<{
      id: string; manufacturer: string; product_name: string; model_number: string; category: string | null;
      display_name: string; task_names: string | null; copy_group_id: string | null;
    }>(`SELECT id, manufacturer, product_name, model_number, category, display_name,
      CASE WHEN COALESCE(category, '') NOT IN (${explicitCategories.map(() => '?').join(', ')}) AND json_valid(analysis_json)
        THEN (SELECT json_group_array(json_object('name', json_extract(task.value, '$.name')))
          FROM json_each(analysis_json, '$.tasks') task WHERE task.type = 'object')
      END AS task_names,
      (SELECT copy.group_id FROM appliance_shared_copies copy
        WHERE copy.owner_uid = appliance.local_owner_uid AND copy.personal_id = appliance.id LIMIT 1) AS copy_group_id
      FROM appliances appliance WHERE household_id = ? AND (local_owner_uid IS NULL OR local_owner_uid = ?)
      ORDER BY display_name`, ...explicitCategories, PERSONAL_HOUSEHOLD_ID, viewer);
    return rows.map(row => {
      const product = { manufacturer: row.manufacturer || null, productName: row.product_name || null, modelNumber: row.model_number || null };
      return { id: row.id, source: 'personal' as const, ...product, category: row.category ?? undefined,
        displayName: applianceDisplayName(product, row.display_name),
        ...(row.copy_group_id ? { copyGroupId: row.copy_group_id } : {}),
        ...(row.task_names ? { analysis: { tasks: JSON.parse(row.task_names) } } : {}) };
    });
  };
  return supportsSeparateSqliteConnection(database) ? withReadOnlySqliteConnection(database, read) : read(database);
}
