import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasm from 'zxing-wasm/reader/zxing_reader.wasm';

prepareZXingModule({ overrides: { locateFile: () => new URL(wasm, import.meta.url).href } });

export async function decodeEan13(canvas) {
  const pixels = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
  const hits = await readBarcodes(pixels, { formats: ['EAN13'], tryDownscale: false, maxNumberOfSymbols: 2 });
  return hits.filter(hit => hit.isValid).map(hit => hit.text);
}
