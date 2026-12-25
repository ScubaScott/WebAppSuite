// Plate API client v0.6.
// Calls api/lookup.php (barcode lookups) and api/restaurant.php (restaurant search, item detail, connection
// check) and turns every failure into a message a person can act on.
// InfinityFree answers with a JavaScript challenge page (it contains "aes.js") when its cookie has
// expired; that page is detected by content type, the page reloads once, and then asks for a manual reload.
(function (root) {
  'use strict';

  var RELOAD_FLAG = 'plateChallengeReload';     // sessionStorage guard: reload once per session

  /** Error carrying a message that is safe to show as-is. */
  function LookupError(message, kind) {
    this.name = 'LookupError';
    this.message = message;
    this.kind = kind || 'error';                   // 'offline', 'challenge', 'rate', 'bad_code', 'not_configured', 'error'
  }
  LookupError.prototype = Object.create(Error.prototype);

  /**
   * Fetches a JSON endpoint. Resolves with {status, ok, data} once the answer is known to be JSON;
   * rejects with a LookupError for the network, hosting challenge, wrong content type and unreadable bodies.
   */
  function getJson(url) {
    return fetch(url, { cache: 'no-store' }).then(function (res) {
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
        return { status: res.status, ok: res.ok, data: data };
      });
    }, function () {
      // fetch rejects when the network is unavailable
      throw new LookupError('This needs a connection', 'offline');
    });
  }

  /** A server error message with its technical detail line, so a failure can be reported precisely. */
  function serverMessage(data, status, fallback) {
    return (data.message || fallback + ' (HTTP ' + status + ').') + (data.detail ? ' ' + data.detail : '');
  }

  /**
   * Looks one normalized code up. Resolves with the parsed JSON, or rejects with a LookupError.
   * options.refresh: bypass the server cache.
   */
  function lookup(code, format, options) {
    var params = new URLSearchParams();
    params.set('code', code);
    if (format) params.set('format', format);
    if (options && options.refresh) params.set('refresh', '1');

    return getJson('api/lookup.php?' + params.toString()).then(function (r) {
      if (r.status === 429) throw new LookupError('Too many lookups. Wait a minute and try again.', 'rate');
      if (r.status === 400) throw new LookupError(r.data.message || 'That code was not accepted.', 'bad_code');
      if (!r.ok || !r.data.sources) throw new LookupError(serverMessage(r.data, r.status, 'The lookup failed'), 'error');
      return r.data;
    });
  }

  /** Shared handling of api/restaurant.php answers: resolves with the data when the answer holds the expected key. */
  function restaurantCall(params, expectedKey) {
    return getJson('api/restaurant.php?' + params.toString()).then(function (r) {
      if (r.status === 429) throw new LookupError('Too many searches. Wait a minute and try again.', 'rate');
      if (r.status === 400) throw new LookupError(r.data.message || 'That search was not accepted.', 'bad_code');
      if (r.status === 503 && r.data.error === 'not_configured') throw new LookupError(r.data.message, 'not_configured');
      if (!r.ok || !r.data[expectedKey]) throw new LookupError(serverMessage(r.data, r.status, 'The restaurant search failed'), 'error');
      return r.data;
    });
  }

  /** Fuzzy menu-item search. options.allFoods: include generic foods, not only brands and restaurants. */
  function restaurantSearch(query, options) {
    var params = new URLSearchParams();
    params.set('q', query);
    if (options && options.allFoods) params.set('type', 'all');
    return restaurantCall(params, 'results');
  }

  /** Shared handling of api/basic.php answers, like restaurantCall. */
  function basicCall(params, expectedKey) {
    return getJson('api/basic.php?' + params.toString()).then(function (r) {
      if (r.status === 429) throw new LookupError('Too many searches. Wait a minute and try again.', 'rate');
      if (!r.ok || !r.data[expectedKey]) throw new LookupError(serverMessage(r.data, r.status, 'The basic food search failed'), 'error');
      return r.data;
    });
  }

  /** Plain unbranded foods matching a name, the plain version first. */
  function basicSearch(query) { return basicCall(new URLSearchParams({ q: query }), 'foods'); }

  /** One basic food's figures and household measures. */
  function basicFood(id) { return basicCall(new URLSearchParams({ id: id }), 'food'); }

  /** Every serving and field of one item. */
  function restaurantFood(foodId) {
    var params = new URLSearchParams();
    params.set('id', foodId);
    return restaurantCall(params, 'food');
  }

  /** Connection check for the restaurant data source. */
  function restaurantCheck() {
    var params = new URLSearchParams();
    params.set('check', '1');
    return restaurantCall(params, 'steps');
  }

  root.PlateApi = {
    lookup: lookup, basicSearch: basicSearch, basicFood: basicFood, restaurantSearch: restaurantSearch, restaurantFood: restaurantFood,
    restaurantCheck: restaurantCheck, LookupError: LookupError
  };
})(window);
