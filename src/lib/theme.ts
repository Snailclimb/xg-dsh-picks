export const THEME_MODES = ["system", "light", "dark"] as const;
export type ThemeMode = (typeof THEME_MODES)[number];
export type ResolvedThemeMode = "light" | "dark";

export const THEME_ACCENTS = [
  { id: "indigo", label: "靛蓝", swatch: "#3e63dd", darkSwatch: "#5472e4" },
  { id: "blue", label: "晴蓝", swatch: "#0090ff", darkSwatch: "#3b9eff" },
  { id: "teal", label: "青绿", swatch: "#12a594", darkSwatch: "#0eb39e" },
  { id: "violet", label: "紫罗兰", swatch: "#6e56cf", darkSwatch: "#7d66d9" },
  { id: "crimson", label: "绯红", swatch: "#e93d82", darkSwatch: "#ee518a" },
  { id: "orange", label: "暖橙", swatch: "#f76b15", darkSwatch: "#ff801f" },
] as const;

export type ThemeAccent = (typeof THEME_ACCENTS)[number]["id"];

export const DEFAULT_THEME_MODE: ThemeMode = "system";
export const DEFAULT_THEME_ACCENT: ThemeAccent = "indigo";
export const THEME_MODE_KEY = "dsh-picks-theme-mode";
export const THEME_ACCENT_KEY = "dsh-picks-theme-accent";

const ACCENT_IDS: ReadonlySet<string> = new Set(THEME_ACCENTS.map((item) => item.id));

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "system" || value === "light" || value === "dark";
}

export function isThemeAccent(value: unknown): value is ThemeAccent {
  return typeof value === "string" && ACCENT_IDS.has(value);
}

export function resolveThemeMode(mode: ThemeMode, prefersDark: boolean): ResolvedThemeMode {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  return prefersDark ? "dark" : "light";
}

const ACCENT_LIST = THEME_ACCENTS.map((item) => item.id).join(",");

/**
 * Synchronous bootstrap snippet injected in `<head>` to apply user theme
 * preferences before first paint on public routes without flashing.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var p=location.pathname;if(p==="/admin"||p.indexOf("/admin/")===0)return;var r=document.documentElement;var m=localStorage.getItem("${THEME_MODE_KEY}");var dark=m==="dark"||(m!=="light"&&window.matchMedia("(prefers-color-scheme: dark)").matches);r.classList.toggle("dark",dark);var a=localStorage.getItem("${THEME_ACCENT_KEY}");var ok=",${ACCENT_LIST},".indexOf(","+a+",")!==-1;if(a&&ok&&a!=="indigo"){r.setAttribute("data-accent",a);}else{r.removeAttribute("data-accent");}}catch(e){}})();`;
