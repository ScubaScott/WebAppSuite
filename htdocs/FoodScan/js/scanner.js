// FoodScan camera scanner v0.1: camera access and barcode decoding.
// Uses the self-hosted barcode-detector ponyfill (ZXing-C++ WebAssembly in vendor/), the same on every
// device because iPhone Safari has no dependable native BarcodeDetector. Only UPC-A, UPC-E, EAN-13 and
// EAN-8 are decoded. The camera starts from a button tap, frames are decoded about 7 times a second, a code
// is accepted after two identical valid reads in a row, and every camera track is stopped when the
// scanner stops or the page is hidden.
(function (root) {
  'use strict';

  var FORMATS = ['upc_a', 'upc_e', 'ean_13', 'ean_8'];
  var DECODE_INTERVAL_MS = 140;        // about 7 decode attempts a second
  var REQUIRED_READS = 2;              // identical reads in a row before a code is accepted
  var MAX_GAP_MS = 1000;               // a pause this long between reads starts the count again
  var MAX_DECODER_ERRORS = 5;          // consecutive decoder failures before giving up
  var WASM_URL = 'vendor/zxing_reader.wasm';

  // ---- Read consensus (pure, tested in tools/foodscan-tests/scanner.test.js) ----------------

  /**
   * Counts identical consecutive reads. feed(reading, now) takes a reading ({ raw, format }) or null for
   * a frame without a valid code, and returns the reading once it has been seen `required` times in a row.
   */
  function createConsensus(required, maxGapMs) {
    var need = required || REQUIRED_READS;
    var gap = maxGapMs || MAX_GAP_MS;
    var lastKey = null;
    var count = 0;
    var lastAt = 0;
    return {
      feed: function (reading, now) {
        if (!reading) {
          if (lastKey !== null && now - lastAt > gap) { lastKey = null; count = 0; }
          return null;
        }
        var key = reading.format + ':' + reading.raw;
        if (key === lastKey && now - lastAt <= gap) count++;
        else { lastKey = key; count = 1; }
        lastAt = now;
        return count >= need ? reading : null;
      },
      reset: function () { lastKey = null; count = 0; lastAt = 0; }
    };
  }

  // ---- Support and error messages ---------------------------------------------------------------

  /** Explains why the camera cannot be used, or returns '' when it can. */
  function unsupportedReason() {
    if (!window.isSecureContext) return 'The camera needs a secure (HTTPS) connection. You can still type the number.';
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      return 'This browser cannot open the camera. You can still type the number.';
    }
    if (typeof WebAssembly !== 'object') return 'This browser cannot run the barcode decoder. You can still type the number.';
    if (!root.BarcodeDetectionAPI) return 'The barcode decoder did not load. Reload the page, or type the number.';
    return '';
  }

  /** Turns a getUserMedia failure into a message that says what to do next. */
  function cameraErrorMessage(err) {
    var name = err && err.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return 'Camera permission was blocked. Allow camera access for this site (on iPhone: Settings > Safari > Camera; on Android: tap the lock icon next to the address > Permissions), then tap Scan again. You can still type the number.';
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device. You can type the number instead.';
    if (name === 'NotReadableError' || name === 'AbortError') return 'The camera is busy or not responding. Close other apps that use it and tap Scan again, or type the number.';
    return 'The camera could not be started. You can type the number instead.';
  }

  // ---- Scanner -------------------------------------------------------------------------------------

  /**
   * Creates a scanner bound to one <video> element.
   * handlers: onResult({ raw, format, norm, seconds }), onStatus(text), onError(text), onStopped(reason),
   *           onTorch(available)
   */
  function createScanner(video, handlers) {
    var stream = null;
    var track = null;
    var running = false;
    var busy = false;
    var timer = null;
    var detector = null;
    var consensus = createConsensus();
    var startedAt = 0;
    var decoderErrors = 0;
    var torchOn = false;

    function say(text) { if (handlers.onStatus) handlers.onStatus(text); }

    /** Points the decoder at the self-hosted wasm file; nothing is fetched from a CDN. */
    function prepareDecoder() {
      var api = root.BarcodeDetectionAPI;
      var url = new URL(WASM_URL, document.baseURI).href;
      api.setZXingModuleOverrides({ locateFile: function (path, prefix) { return path.slice(-5) === '.wasm' ? url : prefix + path; } });
      // Start downloading and compiling the decoder while the camera warms up
      api.prepareZXingModule({ fireImmediately: true }).catch(function () { /* reported when decoding fails */ });
      detector = new api.BarcodeDetector({ formats: FORMATS });
    }

    /** Opens the rear camera at about 1280x720, falling back to any camera. */
    function openCamera() {
      var wanted = { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false };
      return navigator.mediaDevices.getUserMedia(wanted).catch(function (err) {
        if (err && err.name === 'OverconstrainedError') return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        throw err;
      });
    }

    /** Best-effort continuous autofocus, and the torch button when the track supports it. */
    function configureTrack() {
      var caps = {};
      try { caps = track.getCapabilities ? track.getCapabilities() : {}; } catch (e) { caps = {}; }
      if (caps.focusMode && caps.focusMode.indexOf('continuous') !== -1) {
        track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(function () { /* optional */ });
      }
      if (handlers.onTorch) handlers.onTorch(!!caps.torch);
    }

    /** Decodes one frame; schedules the next attempt when it finishes. */
    function tick() {
      if (!running) return;
      if (busy || video.readyState < 2 || !video.videoWidth) { timer = setTimeout(tick, DECODE_INTERVAL_MS); return; }
      busy = true;
      detector.detect(video).then(function (found) {
        decoderErrors = 0;
        if (!running) return;
        var reading = null;
        var norm = null;
        for (var i = 0; i < found.length && !reading; i++) {
          var raw = String(found[i].rawValue || '');
          var n = root.UPC.normalize(raw, found[i].format);
          if (n.ok || n.ambiguous) { reading = { raw: raw, format: found[i].format }; norm = n; }
        }
        var accepted = consensus.feed(reading, performance.now());
        if (accepted) {
          var seconds = (performance.now() - startedAt) / 1000;
          stop('found');
          if (navigator.vibrate) { try { navigator.vibrate(60); } catch (e) { /* vibration is optional */ } }
          handlers.onResult({ raw: accepted.raw, format: accepted.format, norm: norm, seconds: seconds });
        } else if (reading) {
          say('Hold steady…');
        }
      }).catch(function (err) {
        // A frame can fail while the video is still starting; repeated failures mean the decoder is broken
        decoderErrors++;
        if (decoderErrors >= MAX_DECODER_ERRORS) {
          stop('error');
          if (handlers.onError) handlers.onError('The barcode decoder could not run (' + ((err && err.name) || 'error') + '). Reload the page, or type the number.');
        }
      }).then(function () {
        busy = false;
        if (running) timer = setTimeout(tick, DECODE_INTERVAL_MS);
      });
    }

    /** Starts the camera and decoding. Resolves once frames are flowing; rejects after reporting through onError. */
    function start() {
      if (running) return Promise.resolve();
      var reason = unsupportedReason();
      if (reason) { if (handlers.onError) handlers.onError(reason); return Promise.reject(new Error(reason)); }
      running = true;
      consensus.reset();
      decoderErrors = 0;
      say('Starting camera…');
      try { prepareDecoder(); } catch (e) {
        running = false;
        if (handlers.onError) handlers.onError('The barcode decoder could not be prepared. Reload the page, or type the number.');
        return Promise.reject(e);
      }
      return openCamera().then(function (s) {
        if (!running) { s.getTracks().forEach(function (t) { t.stop(); }); return; }   // cancelled while the permission prompt was open
        stream = s;
        track = s.getVideoTracks()[0];
        video.srcObject = s;
        video.muted = true;
        video.setAttribute('playsinline', '');
        configureTrack();
        return video.play().then(function () {
          startedAt = performance.now();
          say('Point the camera at the barcode.');
          tick();
        });
      }).catch(function (err) {
        var wasRunning = running;
        stop('error');
        if (wasRunning && handlers.onError) handlers.onError(cameraErrorMessage(err));
        throw err;
      });
    }

    /** Stops decoding and releases every camera track. */
    function stop(why) {
      var wasRunning = running;
      running = false;
      clearTimeout(timer);
      if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); }
      stream = null;
      track = null;
      torchOn = false;
      video.srcObject = null;
      if (wasRunning && handlers.onStopped) handlers.onStopped(why || 'stopped');
    }

    /** Turns the torch on or off when the camera supports it. */
    function setTorch(on) {
      if (!track) return Promise.resolve(false);
      return track.applyConstraints({ advanced: [{ torch: !!on }] }).then(function () { torchOn = !!on; return torchOn; }, function () { return torchOn; });
    }

    // The camera must never stay on in a hidden page
    document.addEventListener('visibilitychange', function () { if (document.hidden) stop('hidden'); });
    window.addEventListener('pagehide', function () { stop('hidden'); });

    return { start: start, stop: stop, setTorch: setTorch, isRunning: function () { return running; } };
  }

  var api = {
    FORMATS: FORMATS,
    REQUIRED_READS: REQUIRED_READS,
    createConsensus: createConsensus,
    unsupportedReason: unsupportedReason,
    cameraErrorMessage: cameraErrorMessage,
    createScanner: createScanner
  };
  root.FoodScanner = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
