import { requireOptionalNativeModule } from 'expo';
import type { AppleCalendarGateway } from './types';
export const getAppleCalendarGateway = () => requireOptionalNativeModule<AppleCalendarGateway>('LiFlowEventKit');
