// Runs before first paint (a classic script, so the Content-Security-Policy needs no inline
// script). Applies the saved theme, so there is no flash, and makes sure nobody is left on a
// blank page: if the app hasn't drawn anything a few seconds after load (a browser too old
// for ES modules, or a script blocked by an extension), it says so and what to do.

try { const t = localStorage.getItem('dv-theme'); if (t) document.documentElement.dataset.theme = t; } catch (e) { /* storage off */ }

addEventListener('load', function () {
  setTimeout(function () {
    var app = document.getElementById('app');
    if (!app || app.childElementCount) return;
    app.innerHTML = '<div class="noscript"><b>DataVisual couldn’t start in this browser.</b><br>'
      + 'Use a recent Chrome, Edge, Firefox or Safari (2023 or newer), and allow scripts for this site. '
      + 'Your projects are safe: they stay in this browser until you clear its site data.</div>';
  }, 4000);
});
