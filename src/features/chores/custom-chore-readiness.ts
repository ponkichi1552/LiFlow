import { customChoreInput, optionalCustomChoreInput } from '../../domain/chores/custom-chore';

/** The submit affordance uses the same required-field rules as the persisted command. */
export function customChoreReady(name: string, interval: string | number, optional = false) {
  try { (optional ? optionalCustomChoreInput : customChoreInput)(name, interval); return true; } catch { return false; }
}
