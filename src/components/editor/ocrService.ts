import { createWorker, type Worker } from 'tesseract.js';

let activeWorker: Worker | null = null;
let cancelled = false;

export async function runOnDeviceOCR(
  imageSource: HTMLCanvasElement | Blob | string,
  onProgress?: (pct: number) => void
): Promise<string> {
  cancelled = false;
  if (activeWorker) {
    try {
      await activeWorker.terminate();
    } catch {
      // ignore
    }
    activeWorker = null;
  }

  const worker = await createWorker('eng', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        onProgress?.(Math.round(m.progress * 100));
      }
    },
  });
  activeWorker = worker;

  if (cancelled) {
    await worker.terminate();
    activeWorker = null;
    throw new Error('OCR cancelled');
  }

  try {
    const result = await worker.recognize(imageSource);
    return result.data.text.trim();
  } finally {
    await worker.terminate();
    if (activeWorker === worker) activeWorker = null;
  }
}

export async function cancelOnDeviceOCR(): Promise<void> {
  cancelled = true;
  if (activeWorker) {
    try {
      await activeWorker.terminate();
    } catch {
      // ignore
    }
    activeWorker = null;
  }
}
