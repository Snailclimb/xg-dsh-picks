import { sessionLifetime } from "../lib/session-lifetime";

/** A tab left open can renew on the next interaction, even without navigation. */
export function watchSessionActivity(check: () => void) {
  let lastCheck = Date.now();
  const activate = () => {
    if (document.visibilityState !== "visible") return;
    lastCheck = Date.now();
    check();
  };
  const interact = () => {
    if (Date.now() - lastCheck >= sessionLifetime.updateAge * 1000) activate();
  };
  const restore = (event: PageTransitionEvent) => { if (event.persisted) activate(); };
  window.addEventListener("pageshow", restore);
  window.addEventListener("pointerdown", interact);
  window.addEventListener("keydown", interact);
  window.addEventListener("scroll", interact, { passive: true, capture: true });
  document.addEventListener("visibilitychange", activate);
  return () => {
    window.removeEventListener("pageshow", restore);
    window.removeEventListener("pointerdown", interact);
    window.removeEventListener("keydown", interact);
    window.removeEventListener("scroll", interact, true);
    document.removeEventListener("visibilitychange", activate);
  };
}
