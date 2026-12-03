import { File, Paths } from 'expo-file-system';

let previewSequence = 0;
let lastSweep = 0;
const prepared = new Map<string, Promise<File>>();

function sweepPreviewCache() {
  const now = Date.now();
  if (now - lastSweep < 60 * 60_000) return;
  lastSweep = now;
  const cutoff = now - 24 * 60 * 60_000;
  try {
    for (const stored of Paths.cache.list()) if (stored instanceof File && /^liflow-manual-[a-f0-9]{64}(?:-\d+-\d+)?\.(?:pdf|jpg)$/u.test(stored.name)
      && stored.modificationTime !== null && stored.modificationTime < cutoff) {
      stored.delete();
      prepared.delete(stored.name);
    }
  } catch { /* A preview remains usable even if the system pruned one of its older files. */ }
}

function removePreviewFile(file: File) {
  try { if (file.exists) file.delete(); } catch { /* The cache sweep can finish cleanup. */ }
}

async function previewPdf(file: File, title: string, isCurrent: () => boolean) {
  if (!isCurrent()) return;
  if (!await file.canPreview({ mimeType: 'application/pdf' })) throw new Error('この端末でPDFを開けません。PDFを表示できるアプリを確認してください。');
  if (isCurrent()) await file.preview({ mimeType: 'application/pdf', title });
}

export async function openDeviceManual(isCurrent: () => boolean): Promise<void> {
  const { getDocumentAsync } = await import('expo-document-picker');
  if (!isCurrent()) return;
  const selection = await getDocumentAsync({ type: 'application/pdf', multiple: false, copyToCacheDirectory: false });
  if (selection.canceled || !isCurrent()) return;
  const { uri, name } = selection.assets[0];
  if (!/^(?:file|content):\/\//iu.test(uri)) throw new Error('端末で読めるPDFを選んでください。');
  await previewPdf(new File(uri), name, isCurrent);
}

/** The native viewer receives only verified local bytes. Keep the cache file alive while it is open. */
export async function showManualPdf(bytes: Uint8Array, digest: string, title: string, isCurrent: () => boolean): Promise<void> {
  if (!isCurrent()) return;
  sweepPreviewCache();
  const name = `liflow-manual-${digest}.pdf`;
  let pending = prepared.get(name);
  if (pending && !(await pending).exists) pending = prepared.get(name) === pending ? undefined : prepared.get(name);
  if (!pending) {
    const file = new File(Paths.cache, name);
    pending = Promise.resolve().then(async () => {
      try {
        file.create({ overwrite: true });
        await file.write(bytes);
        return file;
      } catch (error) {
        removePreviewFile(file);
        prepared.delete(name);
        throw error;
      }
    });
    prepared.set(name, pending);
  }
  await previewPdf(await pending, title, isCurrent);
}

export type ManualPagePreviewFile = { uri: string; close(): void };

export async function prepareManualPage(bytes: Uint8Array, digest: string, page: number, isCurrent: () => boolean): Promise<ManualPagePreviewFile | undefined> {
  if (!isCurrent()) return;
  const { requireOptionalNativeModule } = await import('expo');
  const renderer = requireOptionalNativeModule<{ renderPagePreview?(uri: string, page: number): Promise<boolean> }>('LiFlowPdfInspection');
  if (!isCurrent()) return;
  if (!renderer?.renderPagePreview || !Number.isSafeInteger(page) || page < 1 || page > 100) {
    throw new Error(`説明書の${page}ページを開けませんでした。`);
  }
  sweepPreviewCache();
  const pdf = new File(Paths.cache, `liflow-manual-${digest}-${Date.now()}-${++previewSequence}.pdf`);
  const image = new File(Paths.cache, pdf.name.replace(/\.pdf$/u, '.jpg'));
  let ready = false;
  try {
    pdf.create({ overwrite: true });
    await pdf.write(bytes);
    if (!isCurrent()) return;
    const rendered = await renderer.renderPagePreview(pdf.uri, page);
    if (!isCurrent()) return;
    if (!rendered || !image.exists) throw new Error(`説明書の${page}ページを開けませんでした。`);
    ready = true;
    return { uri: image.uri, close: () => removePreviewFile(image) };
  } finally {
    removePreviewFile(pdf);
    if (!ready) removePreviewFile(image);
  }
}
