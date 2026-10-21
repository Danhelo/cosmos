// Applies a remembered theme choice before first paint. A file rather than an inline script so the
// server's CSP can keep script-src 'self'.
try {
  var t = localStorage.getItem("cosmos-theme");
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
} catch (e) {}
