// Recipes text reader v1.2: reads printed text from pictures with the suite's on-device Tesseract engine
// (shared with Bingo, downloaded once). A reader is { load(onStage), read(canvases, onStage) -> { text, words }, dispose() },
// where each word is { text, confidence 0-100, dictionary };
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
    // Automatic page layout, so side-by-side columns are read one at a time
    await w.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.AUTO });
    worker = w;
  }

  /** The text of each picture in turn, put in recipe order and joined, and what was made of every word. */
  async function read(canvases, onStage) {
    await load(onStage);
    const pages = [], words = [];
    for (let i = 0; i < canvases.length; i++) {
      if (onStage) onStage('Reading page ' + (i + 1) + ' of ' + canvases.length + '…');
      const { data } = await worker.recognize(canvases[i]);
      pages.push(RecipeOcrLayout.arrange(data.lines.map(l => ({ text: l.text, box: l.bbox,
        words: l.words.map(w => ({ text: w.text, confidence: w.confidence, box: w.bbox })) }))));
      data.words.forEach(w => words.push({ text: w.text, confidence: w.confidence, dictionary: !!w.in_dictionary }));
    }
    return { text: pages.join('\n'), words };
  }

  async function dispose() {
    if (worker) { await worker.terminate(); worker = null; }
  }

  return { load, read, dispose };
})();
