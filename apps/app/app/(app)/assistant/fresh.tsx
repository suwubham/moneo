"use client";

import { useRouter } from "next/navigation";
import { Fragment } from "react";

// Cache Components keeps /assistant alive under <Activity>, so "new chat" would bring back the last chat started there.
// bfcacheId changes on every fresh visit and stays put on back/forward, so only a real return restores it.
export function Fresh({ children }: { children: React.ReactNode }) {
  const { bfcacheId } = useRouter();
  return <Fragment key={bfcacheId}>{children}</Fragment>;
}
