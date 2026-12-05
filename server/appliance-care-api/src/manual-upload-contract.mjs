export const MANUAL_UPLOAD_CONTENT_TYPE = 'application/vnd.liflow.manual-v1+octet-stream';
export const HYBRID_MANUAL_UPLOAD_CONTENT_TYPE = 'application/vnd.liflow.manual-v2+octet-stream';
export const MAX_MANUAL_BYTES = 6 * 1024 * 1024;
export const MANUAL_FIELDS = Object.freeze(['manufacturer', 'productName', 'modelNumber', 'category']);
export const MAX_UPLOADED_MODELS = 20;
// The envelope holds all verified model numbers plus the other identity fields in UTF-8.
export const MANUAL_METADATA_LIMIT = 12 * 1024;
export const MANUAL_TAG_BYTES = 16;
export const HYBRID_MANUAL_PUBLIC_KEY_BYTES = 1216;

// The fixed prefix lets queue workers recognize the suite without changing
// their existing envelope manifest or idempotency key.
const utf8 = new TextEncoder();
const hybridPrefix = 'LiFlowManualXW2!';

function envelopeFormat(contentType, headerPrefix, encapsulatedBytes) {
  const keyOffset = headerPrefix.length;
  const encapsulationOffset = keyOffset + 32;
  const requestOffset = encapsulationOffset + encapsulatedBytes;
  const flagsOffset = requestOffset + 32;
  const headerBytes = flagsOffset + 1;
  return Object.freeze({ contentType, headerPrefix, keyOffset, encapsulationOffset, requestOffset, flagsOffset, headerBytes,
    maximumBytes: headerBytes + 4 + MANUAL_METADATA_LIMIT + MAX_MANUAL_BYTES + MANUAL_TAG_BYTES,
    minimumBytes: headerBytes + 4 + 2 + 32 + MANUAL_TAG_BYTES });
}

export const LEGACY_MANUAL_UPLOAD = envelopeFormat(MANUAL_UPLOAD_CONTENT_TYPE, '', 32);
export const HYBRID_MANUAL_UPLOAD = envelopeFormat(HYBRID_MANUAL_UPLOAD_CONTENT_TYPE, hybridPrefix, 1120);
export const MANUAL_HEADER_BYTES = LEGACY_MANUAL_UPLOAD.headerBytes;
export const MAX_MANUAL_UPLOAD_BYTES = HYBRID_MANUAL_UPLOAD.maximumBytes;
export const MIN_MANUAL_UPLOAD_BYTES = LEGACY_MANUAL_UPLOAD.minimumBytes;

const encodedHybridPrefix = utf8.encode(hybridPrefix);
export const manualUploadFormat = contentType => contentType === HYBRID_MANUAL_UPLOAD_CONTENT_TYPE ? HYBRID_MANUAL_UPLOAD
  : contentType === MANUAL_UPLOAD_CONTENT_TYPE ? LEGACY_MANUAL_UPLOAD : undefined;
export const readManualUploadFormat = bytes => encodedHybridPrefix.every((value, index) => bytes[index] === value)
  ? HYBRID_MANUAL_UPLOAD : LEGACY_MANUAL_UPLOAD;
export const manualHpkeInfo = (hybrid = false) => utf8.encode(hybrid ? 'LiFlow appliance manual upload v2' : 'LiFlow appliance manual upload v1');

export function isManualIdentityText(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 120 && !/[\u0000-\u001f\u007f]/u.test(value);
}

export function isManualModelList(value) {
  if (typeof value !== 'string') return false;
  const models = value.trim().split(' / ', MAX_UPLOADED_MODELS + 1);
  return models.length <= MAX_UPLOADED_MODELS && models.every(isManualIdentityText);
}

export function manualUploadAad(jobId, header) {
  const context = utf8.encode(jobId);
  const aad = new Uint8Array(context.length + header.length);
  aad.set(context);
  aad.set(header, context.length);
  return aad;
}

export function analysisRequestKey(request) {
  return JSON.stringify([...(request.identifyFromManual === true ? ['uploaded-product-v1'] : []), request.manual?.reference ?? 'official-manual-v1',
    ...MANUAL_FIELDS.map(field => (request[field] ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en-US'))]);
}

export function manualUploadIdentity(owner, request) {
  return JSON.stringify(['liflow-manual-upload-v1', owner, analysisRequestKey(request)]);
}
