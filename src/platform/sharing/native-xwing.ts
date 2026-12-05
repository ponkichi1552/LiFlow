import { requireOptionalNativeModule } from 'expo';
import type { XWingKemGateway } from '../../features/sharing/xwing-key-delivery.ts';

/** Existing PDF-only binaries can keep uploading, but cannot enroll as receiving devices. */
export function getNativeSharingXWing(): XWingKemGateway | null {
  const candidate = requireOptionalNativeModule<XWingKemGateway>('LiFlowXWing');
  return candidate && typeof candidate.publicKey === 'function' && typeof candidate.encapsulate === 'function'
    && typeof candidate.decapsulate === 'function' ? candidate : null;
}
