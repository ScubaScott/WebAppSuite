// FoodScan PWA bootstrap: registers the FoodScan service worker (scope = this folder).
// Shared by every FoodScan page; failures are ignored because the pages also work without it.
(function () {
  'use strict';
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(function () {
      // Registration can fail on plain http or in private browsing; the app keeps working online.
    });
  });
})();
