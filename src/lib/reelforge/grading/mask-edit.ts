// Which clip's grading mask is being edited on the monitor (at most one, by clip id). The
// colour panel turns it on; the Shorts preview and Sequence Studio's program monitor show the
// mask's handles while it names the clip they're showing.
import { useSyncExternalStore } from "react";

let target: string | null = null;
const listeners = new Set<() => void>();

export const maskEditTarget = () => target;
export function setMaskEditTarget(id: string | null) {
  if (target === id) return;
  target = id;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useMaskEditTarget = () => useSyncExternalStore(subscribe, maskEditTarget, () => null);
