import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, parentPort, workerData } from 'node:worker_threads';

const languages = ['chi_tra', 'jpn', 'eng'];
const MAX_OCR_MS = 115_000;

export async function readManualScanText(frames, signal) {
  const text = new Map();
  if (!frames.length || signal?.aborted) return text;
  const models = await mkdtemp(join(tmpdir(), 'liflow-ocr-models-'));
  try {
    // Only package-installed language assets are staged here. PDF images stay in memory.
    await Promise.all(languages.map(async language => {
      const file = language + '.traineddata.gz';
      const asset = import.meta.resolve('@tesseract.js-data/' + language + '/4.0.0_best_int/' + file);
      await symlink(fileURLToPath(asset), join(models, file));
    }));
    if (signal?.aborted) return text;
    await new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { env: {}, stdout: true, stderr: true,
        workerData: { models, scanPages: frames.map(({ page, image }) => ({ page, url: image.image_url })) } });
      worker.stdout.resume();
      worker.stderr.resume();
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        void worker.terminate().then(resolve, reject);
      };
      const timer = setTimeout(finish, MAX_OCR_MS);
      signal?.addEventListener('abort', finish, { once: true });
      worker.on('message', ({ page, lines }) => { if (lines?.length) text.set(page, lines); });
      worker.once('exit', finish);
      worker.once('error', finish);
      if (signal?.aborted) finish();
    });
  } catch { /* Page images remain available when OCR cannot read them. */ }
  finally { await rm(models, { recursive: true, force: true }).catch(() => undefined); }
  return text;
}

if (Array.isArray(workerData?.scanPages)) {
  const { createWorker, PSM } = await import('tesseract.js');
  const worker = await createWorker(languages, 1, { langPath: workerData.models, cacheMethod: 'none' });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    for (const { page, url } of workerData.scanPages) {
      const bytes = Buffer.from(url.slice('data:image/jpeg;base64,'.length), 'base64');
      try {
        const { data } = await worker.recognize(bytes, {}, { text: false, blocks: true });
        const lines = data.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines))
          .filter(line => line.confidence >= 35 && line.text.trim()).map(({ bbox, text }) =>
            `[${Math.round(bbox.x0)},${Math.round(bbox.y0)}] ${text.trim()}`).join('\n').slice(0, 7_500);
        parentPort.postMessage({ page, lines });
      } catch { /* Continue with the next page. */ }
      finally { bytes.fill(0); }
    }
  } finally { await worker.terminate(); }
}
