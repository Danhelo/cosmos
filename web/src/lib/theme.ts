export type ThemeChoice = "system" | "light" | "dark";

const KEY = "cosmos-theme";

/** The theme someone picked; dark when they picked none (the app is dark first, public/theme-init.js). */
export function loadTheme(): ThemeChoice {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "system" ? value : "dark";
  } catch {
    return "dark";
  }
}

export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === "system") delete root.dataset.theme;
  else root.dataset.theme = choice;
  try {
    // Auto is stored too: with nothing stored the app starts dark
    localStorage.setItem(KEY, choice);
  } catch {
    // storage unavailable: the choice lasts for this page only
  }
}

/** Applies a theme with a cross-fade where the browser has view transitions and motion is allowed. */
export function switchTheme(choice: ThemeChoice): void {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (still || typeof document.startViewTransition !== "function") return applyTheme(choice);
  const root = document.documentElement;
  // No control eases its colours a second time inside the cross-fade (motion.css)
  root.setAttribute("data-theme-switching", "");
  const done = () => root.removeAttribute("data-theme-switching");
  document.startViewTransition(() => applyTheme(choice)).finished.then(done, done);
}

export function nextTheme(choice: ThemeChoice): ThemeChoice {
  return choice === "system" ? "light" : choice === "light" ? "dark" : "system";
}
