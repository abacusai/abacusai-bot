// Electron can hide a window without changing document.visibilityState.
let hidden = false;
const stops = new Set<() => void>();

export const captureHidden = () => hidden || document.hidden;
export const setWindowHidden = (value: boolean) => {
  hidden = value;
  if (hidden) for (const stop of stops) stop();
};

export const stopWhenHidden = (stop: () => void) => {
  const visibility = () => {
    if (captureHidden()) stop();
  };
  stops.add(stop);
  window.addEventListener("pagehide", stop);
  document.addEventListener("visibilitychange", visibility);
  return () => {
    stops.delete(stop);
    window.removeEventListener("pagehide", stop);
    document.removeEventListener("visibilitychange", visibility);
  };
};
