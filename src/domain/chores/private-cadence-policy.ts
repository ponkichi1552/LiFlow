import { personalChoreHistoryPolicy } from './personal-catalog.ts';
import type { ChoreDefinition, FrequencyMode } from './types';
import type { AdaptiveHistoryPolicy } from '../scheduling/adaptive/history';

export function privateChoreHistoryPolicy(chore: ChoreDefinition, mode: FrequencyMode): AdaptiveHistoryPolicy {
  const policy = personalChoreHistoryPolicy(chore, mode);
  return chore.customPersonal && chore.learnCadenceFromHistory === true ? { ...policy, learnFromHistory: true } : policy;
}
