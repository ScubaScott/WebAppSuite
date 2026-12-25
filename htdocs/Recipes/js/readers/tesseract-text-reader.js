// Recipes text reader v1.0: reads printed text from pictures with the suite's on-device Tesseract engine
// (shared with Bingo, downloaded once). A reader is { load(onStage), read(canvases, onStage) -> text, dispose() };
// another reader with the same shape can replace this one.
const TesseractTextReader = (() => {
  'use strict';

  let worker = null;

  async function load(onStage) {
    if (worker) return;
    await EngineLoader.ensure(['tesseract'], (done, total) => {
      if (onStage && total) onStage('Downloading the text reader (first time only): ' + Math.round(done / total * 100) + '%');
    });
    if (onStage) onStage('Starting the text reader…');
    await EngineLoader.load(['tesseract']);
    const w = await Tesseract.createWorker(EngineLoader.tesseractOptions());
    await w.loadLanguage('eng');
    await w.initialize('eng', Tesseract.OEM.LSTM_ONLY);
    worker = w;
  }

  /** The text of each picture in turn, joined. */
  async function read(canvases, onStage) {
    await load(onStage);
    const pages = [];
    for (let i = 0; i < canvases.length; i++) {
      if (onStage) onStage('Reading page ' + (i + 1) + ' of ' + canvases.length + '…');
      const { data } = await worker.recognize(canvases[i]);
      pages.push(data.text);
    }
    return pages.join('\n');
  }

  async function dispose() {
    if (worker) { await worker.terminate(); worker = null; }
  }

  return { load, read, dispose };
})();
