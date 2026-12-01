"use client";

import { useSyncExternalStore } from "react";

const noop = () => () => {};

// Clerk's widgets render differently on the server; the mismatch made React rebuild the whole page on every load.
export function ClientOnly({ children, fallback = null }: { children: React.ReactNode; fallback?: React.ReactNode }) {
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  return mounted ? children : fallback;
}
