"use client";

import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { type ActionPayload, MessageProcessor, type SurfaceModel, peekValue } from "@a2ui/web_core";
import { useEffect, useRef, useState } from "react";
import type { ChangeView } from "@/lib/modules/assistant/change-view";
import { CHANGES_SURFACE, type ChangesData, type UiMessage, setData } from "@/lib/modules/assistant/ui/catalog";
import { saveChangesAction, skipChangeAction } from "./actions";
import { changesCatalog, viewCatalog } from "./views";

type Processor = MessageProcessor<ReactCatalogComponent>;
type Surface = SurfaceModel<ReactCatalogComponent>;

// Draws one reply's surfaces (its views, then its suggested changes) from the A2UI messages it got, as they arrive.
// `lost`: the reply stopped before it was stored, so its suggestions can no longer be saved.
export function ReplySurfaces({ messages, lost = false }: { messages: UiMessage[]; lost?: boolean }) {
  const ref = useRef<Processor | null>(null);
  ref.current ??= new MessageProcessor([viewCatalog, changesCatalog] as never, (action) => onAction(ref.current!, action));
  const applied = useRef(0);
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
    // Only the new ones: a message is applied once, even when React runs this twice.
    for (const m of messages.slice(applied.current)) p.processMessagesWithErrors([m]);
    applied.current = messages.length;
    setSurfaces([...p.getSurfaces().values()]);
  }, [messages]);

  useEffect(() => {
    const p = ref.current!;
    if (lost && p.getSurface(CHANGES_SURFACE)) p.processMessagesWithErrors([setData(CHANGES_SURFACE, "/state", "lost")]);
  }, [lost, surfaces]);

  if (!surfaces.length) return null;
  return (
    <div className="mt-4 flex flex-col gap-4">
      {surfaces.map((s) => (
        <div key={s.id} className="rise-1 min-w-0">
          <A2uiSurface surface={s} />
        </div>
      ))}
    </div>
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
