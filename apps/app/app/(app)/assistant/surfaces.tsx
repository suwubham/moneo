"use client";

import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { type ActionPayload, MessageProcessor, type SurfaceModel, peekValue } from "@a2ui/web_core";
import { useEffect, useRef, useState } from "react";
import type { ChangeView } from "@/lib/modules/assistant/change-view";
import { CHANGES_SURFACE, type ChangesData, type UiMessage, setData } from "@/lib/modules/assistant/ui/catalog";
import { saveChangesAction, skipChangeAction } from "./actions";
import { ReplyLive, changesCatalog, viewCatalog } from "./views";

type Processor = MessageProcessor<ReactCatalogComponent>;

// Time between one part of a view landing and the next while a reply streams.
const PACE = 120;
type Surface = SurfaceModel<ReactCatalogComponent>;

// Draws one reply's surfaces (its views, then its suggested changes) from the A2UI messages it got, as they arrive.
// `live`: the reply is still streaming, so frames for parts not written yet show.
// `lost`: the reply stopped before it was stored, so its suggestions can no longer be saved.
export function ReplySurfaces({ messages, live = false, lost = false }: { messages: UiMessage[]; live?: boolean; lost?: boolean }) {
  const ref = useRef<Processor | null>(null);
  ref.current ??= new MessageProcessor([viewCatalog, changesCatalog] as never, (action) => onAction(ref.current!, action));
  const queued = useRef(0);
  const queue = useRef<UiMessage[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [surfaces, setSurfaces] = useState<Surface[]>([]);

  useEffect(() => {
    const p = ref.current!;
    const list = () => setSurfaces([...p.getSurfaces().values()]);
    const created = p.onSurfaceCreated(list);
    const deleted = p.onSurfaceDeleted(list);
    return () => {
      created.unsubscribe();
      deleted.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const p = ref.current!;
    // Only the new ones: a message is queued once, even when React runs this twice.
    queue.current.push(...messages.slice(queued.current));
    queued.current = messages.length;
    const apply = (m: UiMessage) => p.processMessagesWithErrors([m]);
    const stop = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    // While the reply streams, parts land one at a time, top-down, a beat apart: the model often hands over a
    // whole view at once, and this is what makes it build. A stored reply, or someone who asked for less motion, gets it whole.
    if (!live || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      stop();
      queue.current.splice(0).forEach(apply);
      setSurfaces([...p.getSurfaces().values()]);
      return;
    }
    if (timer.current) return;
    const tick = () => {
      const m = queue.current.shift();
      if (!m) return void (timer.current = null);
      apply(m);
      setSurfaces([...p.getSurfaces().values()]);
      timer.current = setTimeout(tick, PACE);
    };
    tick();
  }, [messages, live]);

  // The queue's timer goes with the reply. Cleared to null, so a remount (React's dev double-mount) picks the queue up again.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  useEffect(() => {
    const p = ref.current!;
    if (lost && p.getSurface(CHANGES_SURFACE)) p.processMessagesWithErrors([setData(CHANGES_SURFACE, "/state", "lost")]);
  }, [lost, surfaces]);

  if (!surfaces.length) return null;
  return (
    <ReplyLive value={live}>
      <div className="mt-4 flex flex-col gap-4">
        {surfaces.map((s) => (
          // Views take the chat's full width; the suggestions card reads like text, so it keeps to a text column.
          <div key={s.id} className={`rise-1 min-w-0 ${s.id === CHANGES_SURFACE ? "max-w-[68ch]" : ""}`}>
            <A2uiSurface surface={s} />
          </div>
        ))}
      </div>
    </ReplyLive>
  );
}

// Save and Skip on the suggestions card. The server action checks everything again; the card only shows the outcome.
async function onAction(p: Processor, action: ActionPayload) {
  const surface = p.getSurface(action.surfaceId);
  if (!surface || action.surfaceId !== CHANGES_SURFACE) return;
  const read = <K extends keyof ChangesData>(key: K) => peekValue(surface.dataModel.getSignal<ChangesData[K]>(`/${key}`)) as ChangesData[K];
  const set = <K extends keyof ChangesData>(key: K, value: ChangesData[K]) => {
    p.processMessagesWithErrors([setData(CHANGES_SURFACE, `/${key}`, value)]);
  };
  const status = (ids: string[], to: ChangeView["status"]) =>
    set(
      "changes",
      read("changes").map((c) => (ids.includes(c.id) ? { ...c, status: to } : c)),
    );
  const fail = (entries: [string, string][]) => set("errors", { ...read("errors"), ...Object.fromEntries(entries) });

  const ids =
    action.name === "save_changes" ? ((action.context.ids as string[] | undefined) ?? []) : action.name === "skip_change" ? [String(action.context.id)] : [];
  if (!ids.length) return;
  set("busy", [...read("busy"), ...ids]);
  set("errors", Object.fromEntries(Object.entries(read("errors")).filter(([k]) => !ids.includes(k))));
  try {
    if (action.name === "save_changes") {
      const res = await saveChangesAction(ids);
      if (!res?.ok) return fail(ids.map((id) => [id, res?.error.message ?? "Could not save. Try again."]));
      const results = res.data ?? [];
      status(
        results.filter((r) => r.ok).map((r) => r.id),
        "saved",
      );
      fail(results.filter((r) => !r.ok).map((r) => [r.id, r.message ?? "Could not save."]));
    } else {
      const res = await skipChangeAction(ids[0]);
      if (res?.ok) status(ids, "skipped");
      else fail([[ids[0], res?.error.message ?? "Could not skip. Try again."]]);
    }
  } catch {
    fail(ids.map((id) => [id, "Could not reach the server. Try again."]));
  } finally {
    set(
      "busy",
      read("busy").filter((id) => !ids.includes(id)),
    );
  }
}
