// Applies the theme before first paint: the one remembered, else dark (the app is dark first). "system" is
// Auto, which leaves data-theme off so the system's setting decides. Keep in step with lib/theme.ts's
// loadTheme. A file rather than an inline script so the server's CSP can keep script-src 'self'.
var t = null;
try {
  t = localStorage.getItem("cosmos-theme");
} catch (e) {}
if (t !== "light" && t !== "system") t = "dark";
if (t !== "system") document.documentElement.dataset.theme = t;
