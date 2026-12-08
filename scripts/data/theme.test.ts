import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import {
  DEFAULT_THEME_ACCENT,
  THEME_ACCENTS,
  THEME_ACCENT_KEY,
  THEME_INIT_SCRIPT,
  THEME_MODE_KEY,
  isThemeAccent,
  isThemeMode,
  resolveThemeMode,
} from "../../src/lib/theme";
import { projectRoot } from "./storage";

function runInitScript(options: {
  pathname: string;
  storage?: Record<string, string>;
  prefersDark?: boolean;
  throwStorage?: boolean;
}) {
  const classes = new Set<string>();
  const attributes = new Map<string, string>();
  const storageMap = new Map(Object.entries(options.storage ?? {}));

  const sandbox = {
    location: { pathname: options.pathname },
    window: {
      matchMedia: () => ({ matches: Boolean(options.prefersDark) }),
    },
    localStorage: {
      getItem(key: string) {
        if (options.throwStorage) throw new Error("storage blocked");
        return storageMap.get(key) ?? null;
      },
    },
    document: {
      documentElement: {
        classList: {
          toggle(name: string, force?: boolean) {
            if (force === undefined) {
              if (classes.has(name)) classes.delete(name);
              else classes.add(name);
              return;
            }
            if (force) classes.add(name);
            else classes.delete(name);
          },
        },
        setAttribute(name: string, value: string) {
          attributes.set(name, value);
        },
        removeAttribute(name: string) {
          attributes.delete(name);
        },
      },
    },
  };

  vm.runInNewContext(THEME_INIT_SCRIPT, sandbox);
  return { classes, attributes };
}

test("theme guards and mode resolution handle valid and invalid values", () => {
  assert.equal(isThemeMode("system"), true);
  assert.equal(isThemeMode("light"), true);
  assert.equal(isThemeMode("dark"), true);
  assert.equal(isThemeMode("midnight"), false);

  for (const item of THEME_ACCENTS) {
    assert.equal(isThemeAccent(item.id), true);
  }
  assert.equal(isThemeAccent("unknown"), false);

  assert.equal(resolveThemeMode("system", true), "dark");
  assert.equal(resolveThemeMode("system", false), "light");
  assert.equal(resolveThemeMode("light", true), "light");
  assert.equal(resolveThemeMode("dark", false), "dark");
});

test("THEME_INIT_SCRIPT applies dark mode and accent on public routes before hydration", () => {
  const darkBlue = runInitScript({
    pathname: "/",
    storage: { [THEME_MODE_KEY]: "dark", [THEME_ACCENT_KEY]: "blue" },
    prefersDark: false,
  });
  assert.equal(darkBlue.classes.has("dark"), true);
  assert.equal(darkBlue.attributes.get("data-accent"), "blue");

  const systemDarkDefault = runInitScript({
    pathname: "/plugins/demo",
    storage: { [THEME_MODE_KEY]: "system", [THEME_ACCENT_KEY]: DEFAULT_THEME_ACCENT },
    prefersDark: true,
  });
  assert.equal(systemDarkDefault.classes.has("dark"), true);
  assert.equal(systemDarkDefault.attributes.has("data-accent"), false);

  const explicitLightInvalidAccent = runInitScript({
    pathname: "/guide",
    storage: { [THEME_MODE_KEY]: "light", [THEME_ACCENT_KEY]: "invalid-color" },
    prefersDark: true,
  });
  assert.equal(explicitLightInvalidAccent.classes.has("dark"), false);
  assert.equal(explicitLightInvalidAccent.attributes.has("data-accent"), false);
});

test("THEME_INIT_SCRIPT skips admin routes and tolerates storage errors", () => {
  for (const adminPath of ["/admin", "/admin/plugins"]) {
    const result = runInitScript({
      pathname: adminPath,
      storage: { [THEME_MODE_KEY]: "dark", [THEME_ACCENT_KEY]: "crimson" },
      prefersDark: true,
    });
    assert.equal(result.classes.has("dark"), false);
    assert.equal(result.attributes.has("data-accent"), false);
  }

  assert.doesNotThrow(() => {
    runInitScript({ pathname: "/", throwStorage: true, prefersDark: true });
  });
});

test("globals.css defines dark mode and every non-default accent preset", () => {
  const css = readFileSync(join(projectRoot, "src/app/globals.css"), "utf8");
  assert.match(css, /html\.dark\s*\{/);
  for (const item of THEME_ACCENTS) {
    if (item.id === DEFAULT_THEME_ACCENT) continue;
    assert.ok(css.includes(`[data-accent="${item.id}"]`), `Missing CSS rule for accent ${item.id}`);
  }
});
