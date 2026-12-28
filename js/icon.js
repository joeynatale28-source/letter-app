/* The browser tab icon: white on a dark system, black on a light one, swapped the moment the system changes.
   It follows the system and not Letter's own theme, because the system is what colors the tab strip.
   The links in the page stay as the fallback without JavaScript. */
(function () {
  if (!window.matchMedia || !document.currentScript) return;
  var shown, dark = matchMedia('(prefers-color-scheme: dark)'), root = document.currentScript.src.replace(/js\/icon\.js.*$/, '');
  function set() {
    var tone = dark.matches ? 'dark' : 'light';
    if (tone === shown) return;
    shown = tone;
    document.querySelectorAll('link[rel="icon"]').forEach(function (l) { l.remove(); });
    [16, 32, 48].forEach(function (n) {
      var l = document.createElement('link');
      l.rel = 'icon'; l.type = 'image/png'; l.sizes = n + 'x' + n; l.href = root + 'assets/favicon-' + tone + '-' + n + '.png';
      document.head.appendChild(l);
    });
  }
  set();
  if (dark.addEventListener) dark.addEventListener('change', set); else dark.addListener(set);
  // A tab that slept through the change catches up when it is opened again.
  document.addEventListener('visibilitychange', function () { if (!document.hidden) set(); });
})();
