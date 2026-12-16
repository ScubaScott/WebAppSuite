// FoodScan UPC handling v0.2: pure functions, no DOM and no network.
// Cleans, validates and normalizes barcodes, and builds the GTIN-14 used as the internal key for
// caching, logging and comparison. api/lib/gtin.php implements the same rules for the server; both
// are tested against the same vectors (tools/foodscan-tests).
(function (root) {
  'use strict';

  var UPC_VERSION = '0.2';

  /** Strips spaces and dashes; returns { ok, digits, error }. Anything else besides digits is rejected. */
  function clean(input) {
    var text = String(input === undefined || input === null ? '' : input).replace(/[\s-]+/g, '');
    if (text === '') return { ok: false, digits: '', error: 'Enter a barcode number.' };
    if (!/^\d+$/.test(text)) return { ok: false, digits: '', error: 'Use digits only (spaces and dashes are fine).' };
    return { ok: true, digits: text, error: '' };
  }

  /** True when the last digit is the correct GTIN check digit for the rest (8, 12, 13 or 14 digits). */
  function checkDigitValid(code) {
    if (!/^\d+$/.test(code) || code.length < 2) return false;
    var sum = 0;
    // From the digit next to the check digit, weights alternate 3, 1, 3, 1 ...
    for (var i = code.length - 2, weight = 3; i >= 0; i--, weight = 4 - weight) {
      sum += Number(code.charAt(i)) * weight;
    }
    return (10 - (sum % 10)) % 10 === Number(code.charAt(code.length - 1));
  }

  /** Expands an 8-digit UPC-E code to its 12-digit UPC-A form, or returns null when it is not expandable. */
  function expandUpcE(code) {
    if (!/^\d{8}$/.test(code)) return null;
    var numberSystem = code.charAt(0);
    if (numberSystem !== '0' && numberSystem !== '1') return null;
    var d = code.slice(1, 7).split('');       // the six data digits d1..d6
    var check = code.charAt(7);
    var last = d[5];
    var body;
    if (last === '0' || last === '1' || last === '2') body = d[0] + d[1] + last + '0000' + d[2] + d[3] + d[4];
    else if (last === '3') body = d[0] + d[1] + d[2] + '00000' + d[3] + d[4];
    else if (last === '4') body = d[0] + d[1] + d[2] + d[3] + '00000' + d[4];
    else body = d[0] + d[1] + d[2] + d[3] + d[4] + '0000' + last;
    return numberSystem + body + check;
  }

  /** Left-pads a valid code with zeros to 14 digits (the internal GTIN-14 key). */
  function toGtin14(code) {
    return ('00000000000000' + code).slice(-14);
  }

  /**
   * Validates and normalizes one barcode.
   * formatHint (optional, from the scanner): 'upc_a', 'upc_e', 'ean_13', 'ean_8'. It decides the
   * ambiguous 8-digit case; without a hint, an 8-digit code that is valid both ways is reported as
   * ambiguous so the caller can ask the person.
   * Returns { ok:true, code, format, gtin14, expanded } or { ok:false, error } or
   * { ok:false, ambiguous:true, candidates:[{ format, code, label }] }.
   * `code` is the canonical code to look up (a UPC-E is expanded to UPC-A); `format` is its format.
   */
  function normalize(input, formatHint) {
    var cleaned = clean(input);
    if (!cleaned.ok) return { ok: false, error: cleaned.error };
    var code = cleaned.digits;

    if (code.length === 8) {
      var expanded = expandUpcE(code);
      var upcEok = !!expanded && checkDigitValid(expanded);
      var ean8ok = checkDigitValid(code);
      if (formatHint === 'upc_e') {
        if (!upcEok) return { ok: false, error: 'That UPC-E code has a bad check digit.' };
        return { ok: true, code: expanded, format: 'upc_a', gtin14: toGtin14(expanded), expanded: true };
      }
      if (formatHint === 'ean_8') {
        if (!ean8ok) return { ok: false, error: 'That EAN-8 code has a bad check digit.' };
        return { ok: true, code: code, format: 'ean_8', gtin14: toGtin14(code), expanded: false };
      }
      if (upcEok && ean8ok) {
        return {
          ok: false, ambiguous: true,
          error: 'This 8-digit code is valid as both a UPC-E and an EAN-8. Choose which one it is.',
          candidates: [
            { format: 'upc_e', code: expanded, label: 'UPC-E (expands to ' + expanded + ')' },
            { format: 'ean_8', code: code, label: 'EAN-8 (' + code + ')' }
          ]
        };
      }
      if (upcEok) return { ok: true, code: expanded, format: 'upc_a', gtin14: toGtin14(expanded), expanded: true };
      if (ean8ok) return { ok: true, code: code, format: 'ean_8', gtin14: toGtin14(code), expanded: false };
      return { ok: false, error: 'Bad check digit: this is not a valid UPC-E or EAN-8 code.' };
    }

    var formats = { 12: 'upc_a', 13: 'ean_13', 14: 'gtin_14' };
    var format = formats[code.length];
    if (!format) return { ok: false, error: 'A barcode has 8, 12, 13 or 14 digits; this has ' + code.length + '.' };
    if (!checkDigitValid(code)) return { ok: false, error: 'Bad check digit: that number is not a valid barcode. Check for a typo.' };
    // A UPC-A is an EAN-13 with a leading zero (scanners often report it that way); it is the same product,
    // so it is shown and looked up as the 12-digit UPC-A
    if (format === 'ean_13' && code.charAt(0) === '0') return { ok: true, code: code.slice(1), format: 'upc_a', gtin14: toGtin14(code), expanded: false };
    return { ok: true, code: code, format: format, gtin14: toGtin14(code), expanded: false };
  }

  /** The code to send to Open Food Facts: the 12/13-digit code (its API normalizes leading zeros). */
  function offCode(gtin14) {
    if (gtin14.slice(0, 2) === '00') return gtin14.slice(2);     // 12 digits (UPC-A)
    if (gtin14.charAt(0) === '0') return gtin14.slice(1);        // 13 digits (EAN-13)
    return gtin14;                                               // genuine GTIN-14
  }

  /** USDA codes to try in order: 12-digit, 13-digit, 14-digit, then without leading zeros (no duplicates). */
  function usdaCandidates(gtin14) {
    var list = [];
    var tries = [gtin14.slice(2), gtin14.slice(1), gtin14, gtin14.replace(/^0+/, '')];
    var zeroPrefix = [gtin14.slice(0, 2) === '00', gtin14.charAt(0) === '0', true, true];
    for (var i = 0; i < tries.length; i++) {
      if (zeroPrefix[i] && tries[i] !== '' && list.indexOf(tries[i]) === -1) list.push(tries[i]);
    }
    return list;
  }

  var api = {
    version: UPC_VERSION,
    clean: clean,
    checkDigitValid: checkDigitValid,
    expandUpcE: expandUpcE,
    toGtin14: toGtin14,
    normalize: normalize,
    offCode: offCode,
    usdaCandidates: usdaCandidates
  };

  root.UPC = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
