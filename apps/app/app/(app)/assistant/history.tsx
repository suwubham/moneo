"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Search } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { deleteConversationAction, searchConversationsAction } from "./actions";

type Item = { id: string; title: string };

const field =
  "h-9 w-full rounded-full border border-line bg-night pr-3 pl-9 text-[.88rem] text-ink placeholder:text-ash outline-none transition-colors duration-200 ease-soft focus:border-steel";

export function History({ items }: { items: Item[] }) {
  const path = usePathname();
  const current = path.startsWith("/assistant/") ? path.split("/")[2] : null;
  const [busy, start] = useTransition();
  const [err, setErr] = useState<string>();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Item[] | null>(null);
  const [searching, setSearching] = useState(false);
  const q = query.trim();

  // Only the latest 50 chats are loaded, so a search asks the server, which looks through all of them.
  useEffect(() => {
    if (!q) return;
    let stale = false;
    const t = setTimeout(async () => {
      setSearching(true);
      const res = await searchConversationsAction(q);
      if (stale) return;
      setSearching(false);
      setFound(res?.ok ? (res.data ?? []) : []);
    }, 250);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [q]);

  const shown = q ? (found ?? []) : items;

  return (
    <nav aria-label="Past chats" className="flex flex-col gap-3 lg:max-h-[calc(100svh-9rem)]">
      <Link
        href="/assistant"
        className={`flex shrink-0 items-center gap-2 rounded-full border border-line px-4 py-2 font-mono text-[.8rem] transition-colors duration-300 ease-soft hover:border-steel ${current ? "" : "bg-night-3"}`}
      >
        + new chat
      </Link>
      {items.length > 0 && (
        <div className="relative shrink-0">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-3.5 -translate-y-1/2 text-ash" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (!e.target.value.trim()) setFound(null);
            }}
            placeholder="Find a chat"
            aria-label="Find a chat"
            autoComplete="off"
            className={field}
          />
        </div>
      )}
      {items.length === 0 ? (
        <p className="label px-1">Past chats show up here.</p>
      ) : q && !searching && found?.length === 0 ? (
        <p className="label px-1">No chat matches “{q}”.</p>
      ) : (
        <ul
          aria-busy={searching}
          className={`thin-scroll flex gap-1.5 overflow-x-auto pb-1 transition-opacity duration-200 lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-x-visible lg:overflow-y-auto lg:pr-1 ${searching ? "opacity-60" : ""}`}
        >
          {shown.map((c) => {
            const on = c.id === current;
            return (
              <li key={c.id} className="shrink-0 lg:shrink">
                <div className={`group flex items-center rounded-xl ${on ? "bg-night-3" : "hover:bg-night-2"}`}>
                  <Link href={`/assistant/${c.id}`} aria-current={on ? "page" : undefined} className="block max-w-56 min-w-0 flex-1 truncate px-3 py-2 text-[.9rem] lg:max-w-none">
                    {c.title}
                  </Link>
                  {on && (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label="Delete this chat"
                      onClick={() =>
                        start(async () => {
                          const res = await deleteConversationAction(c.id);
                          if (res && !res.ok) setErr(res.error.message);
                        })
                      }
                      className="mr-1 grid size-7 shrink-0 place-items-center rounded-full text-ink-soft hover:text-accent"
                    >
                      <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                        <path d="M6 6l12 12M18 6L6 18" />
                      </svg>
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {err && <p className="text-[.85rem] text-accent">{err}</p>}
    </nav>
  );
}
