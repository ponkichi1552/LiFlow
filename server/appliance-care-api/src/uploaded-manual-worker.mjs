import { parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { normalizeManualText } from './manual-interval-evidence.mjs';
import { manualTextRows, summarizeManualPage, manualRegionCrops, MAX_REREAD_IMAGE_BYTES, MAX_REVIEW_FRAMES, MAX_REVIEW_IMAGE_BYTES,
  MAX_REVIEW_PREVIEW_BYTES, MAX_ROW_REVIEW_IMAGE_BYTES } from './manual-review-layout.mjs';
// No remote resources or PDF scripting is used. The worker receives bytes, not a URL or credentials.
const { getDocument, Util, AnnotationMode } = await import('pdfjs-dist/legacy/build/pdf.mjs');
// Some PDFs need the package's built-in character maps to expose their text layer.
const packageFile = import.meta.resolve('pdfjs-dist/package.json');
const rendering = Array.isArray(workerData.renderRegions);
const cMapUrl = workerData.collectIntervalText || rendering ? fileURLToPath(new URL('./cmaps/', packageFile)) : undefined;
const task = getDocument({ data: new Uint8Array(workerData.bytes), isEvalSupported: false, enableXfa: false,
  useWasm: false, useWorkerFetch: false, disableFontFace: true, stopAtErrors: true, verbosity: 0, cMapUrl,
  ...(rendering ? { standardFontDataUrl: fileURLToPath(new URL('./standard_fonts/', packageFile)),
    // CCITT and JPEG 2000 also need the bundled JavaScript decoder when Wasm is disabled.
    wasmUrl: new URL('./wasm/', packageFile).href,
    maxImageSize: 16_000_000, canvasMaxAreaInBytes: 16_000_000 } : {}) });
try {
  const document = await task.promise;
  if (document.numPages < 1 || document.numPages > workerData.maxPages) throw new Error('Page limit');
  if (rendering) {
    await renderRegions(document, workerData.renderRegions, workerData.renderMode);
    parentPort.postMessage({ renderingComplete: true });
  } else {
    parentPort.postMessage({ pages: document.numPages });
  }
  if (!rendering && workerData.collectIntervalText) {
    // Keep only bounded, job-local text for matching a short quoted passage.
    const textByPage = [];
    const layout = [];
    let remaining = 256 * 1024;
    let layoutRemaining = 384 * 1024;
    for (let number = 1; number <= document.numPages && (remaining > 0 || workerData.collectReviewLayout); number += 1) {
      try {
        const page = await document.getPage(number);
        const { items } = remaining > 0 || layoutRemaining > 0 ? await page.getTextContent() : { items: [] };
        if (remaining > 0) {
          const lines = items.map(item => (item.str ?? '') + (item.hasEOL ? '\n' : ' ')).join('');
          const text = normalizeManualText(lines).slice(0, remaining);
          textByPage[number - 1] = text;
          remaining -= text.length;
        }
        if (workerData.collectReviewLayout) {
          const viewport = page.getViewport({ scale: 1 });
          const summary = summarizeManualPage(number, viewport, manualTextRows(items, viewport, Util.transform));
          summary.text = summary.text.slice(0, layoutRemaining);
          layoutRemaining -= summary.text.length;
          layout.push(summary);
        }
        page.cleanup();
        // Fonts and CMaps can otherwise accumulate across a long Japanese manual.
        if (number % 4 === 0 && number < document.numPages) await document.cleanup();
      } catch {
        // A missing text layer leaves the automatic cycle unset for that page.
      }
    }
    parentPort.postMessage({ intervalTextByPage: textByPage, ...(workerData.collectReviewLayout ? { layout } : {}) });
  }
} catch { parentPort.postMessage({ rejected: true }); }
finally { await task.destroy(); }

async function renderRegions(document, regions, mode) {
  const preview = mode === 'preview';
  const reread = mode === 'reread';
  const rowReview = mode === 'rows' || reread;
  let remaining = preview ? MAX_REVIEW_PREVIEW_BYTES
    : reread ? MAX_REREAD_IMAGE_BYTES : rowReview ? MAX_ROW_REVIEW_IMAGE_BYTES : MAX_REVIEW_IMAGE_BYTES;
  let count = 0;
  for (const [index, { page: number, anchors, scanned }] of regions.entries()) {
    if (count >= MAX_REVIEW_FRAMES || remaining < 8_000) break;
    if (!Number.isInteger(number) || number < 1 || number > document.numPages) continue;
    const page = await document.getPage(number);
    try {
      const viewport = page.getViewport({ scale: 1 });
      let rows = [];
      if (anchors.length) {
        try { rows = manualTextRows((await page.getTextContent()).items, viewport, Util.transform); } catch { /* Use the enclosing page. */ }
      }
      const crops = preview ? [{ x: 0, y: 0, right: viewport.width, bottom: viewport.height }]
        : manualRegionCrops(viewport, rows, anchors, reread);
      for (const [part, crop] of crops.entries()) {
        if (count >= MAX_REVIEW_FRAMES || remaining < 8_000) break;
        const width = crop.right - crop.x;
        const height = crop.bottom - crop.y;
        const maxWidth = preview ? 680 : reread && scanned ? 1_600 : 1_280;
        const maxHeight = preview ? 930 : reread && scanned ? 1_950 : 1_520;
        const scale = Math.min(3, maxWidth / width, maxHeight / height);
        const target = document.canvasFactory.create(Math.ceil(width * scale), Math.ceil(height * scale));
        try {
          await page.render({ canvasContext: target.context, viewport: page.getViewport({ scale }),
            transform: [1, 0, 0, 1, -crop.x * scale, -crop.y * scale], annotationMode: AnnotationMode.DISABLE }).promise;
          const budget = rowReview ? Math.floor(remaining / (regions.length - index - 1 + crops.length - part)) : remaining;
          let jpeg = target.canvas.toBuffer('image/jpeg', preview ? 78 : 88);
          if (rowReview) {
            // Earlier pages must leave room for later scanned rows and referenced diagrams.
            for (const quality of [76, 64, 52, 40]) {
              if (jpeg.length <= budget) break;
              jpeg = target.canvas.toBuffer('image/jpeg', quality);
            }
          }
          if (jpeg.length > remaining) continue;
          remaining -= jpeg.length;
          count++;
          const cropped = width < viewport.width || height < viewport.height;
          const text = cropped && rows.length ? rows.filter(row => row.y <= crop.bottom && row.bottom >= crop.y
            && row.x <= crop.right && row.right >= crop.x).map(row => row.text).join('\n').slice(0, 2_600) : undefined;
          parentPort.postMessage({ frame: { page: number, part: part + 1, jpeg, cropped, text } });
        } finally { document.canvasFactory.destroy(target); }
      }
    } catch { /* Keep successful regions when a page is unreadable. */ }
    finally { page.cleanup(); }
  }
}
