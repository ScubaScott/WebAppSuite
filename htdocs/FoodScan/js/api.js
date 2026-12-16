// FoodScan lookup API client v0.3.
// Calls api/lookup.php and turns every failure into a message a person can act on.
// InfinityFree answers with a JavaScript challenge page (it contains "aes.js") when its cookie has
// expired; that page is detected by content type, the page reloads once, and then asks for a manual reload.
(function (root) {
  'use strict';

  var RELOAD_FLAG = 'foodscanChallengeReload';     // sessionStorage guard: reload once per session

  /** Error carrying a message that is safe to show as-is. */
  function LookupError(message, kind) {
    this.name = 'LookupError';
    this.message = message;
    this.kind = kind || 'error';                   // 'offline', 'challenge', 'rate', 'bad_code', 'error'
  }
  LookupError.prototype = Object.create(Error.prototype);

  /**
   * Looks one normalized code up. Resolves with the parsed JSON, or rejects with a LookupError.
   * options.refresh: bypass the server cache.
   */
  function lookup(code, format, options) {
    var params = new URLSearchParams();
    params.set('code', code);
    if (format) params.set('format', format);
    if (options && options.refresh) params.set('refresh', '1');

    return fetch('api/lookup.php?' + params.toString(), { cache: 'no-store' }).then(function (res) {
      var type = (res.headers.get('content-type') || '').toLowerCase();
      return res.text().then(function (text) {
        if (type.indexOf('json') === -1) {
          // The hosting challenge page arrives as HTML where JSON was expected
          if (text.indexOf('aes.js') !== -1) {
            if (!sessionStorage.getItem(RELOAD_FLAG)) {
              sessionStorage.setItem(RELOAD_FLAG, '1');
              location.reload();
              return new Promise(function () { /* page is reloading */ });
            }
            throw new LookupError('Hosting security check, please reload', 'challenge');
          }
          throw new LookupError('The server sent an unexpected answer (' + (type || 'no content type') + ').', 'error');
        }
        sessionStorage.removeItem(RELOAD_FLAG);
        var data;
        try { data = JSON.parse(text); } catch (e) { throw new LookupError('The server answer could not be read.', 'error'); }
        if (res.status === 429) throw new LookupError('Too many lookups. Wait a minute and try again.', 'rate');
        if (res.status === 400) throw new LookupError(data.message || 'That code was not accepted.', 'bad_code');
        // A server error carries a technical detail line; it is shown so a failure can be reported precisely
        if (!res.ok || !data.sources) throw new LookupError((data.message || 'The lookup failed (HTTP ' + res.status + ').') + (data.detail ? ' ' + data.detail : ''), 'error');
        return data;
      });
    }, function () {
      // fetch rejects when the network is unavailable
      throw new LookupError('Lookup needs a connection', 'offline');
    });
  }

  root.FoodScanApi = { lookup: lookup, LookupError: LookupError };
})(window);
