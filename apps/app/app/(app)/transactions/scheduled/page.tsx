import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireProfile } from "@/lib/core/auth";
import { dayLabel, todayIso } from "@/lib/core/dates";
import { getAccounts } from "@/lib/modules/accounts/service";
import { getCategories } from "@/lib/modules/categories/service";
import { repeatLabel } from "@/lib/modules/schedules/repeat";
import { getDueSchedules, getSchedules } from "@/lib/modules/schedules/service";
import { Empty } from "../../../_components/empty";
import { PageTitle } from "../../../_components/page-title";
import { Reveal } from "../../../_components/reveal";
import { ListSkeleton } from "../../../_components/skeleton";
import { btn, btnPrimary, card } from "../../../_components/styles";
import { NewAccountButton } from "../../accounts/account-drawers";
import { DueList, EditSchedule, NewScheduleButton, ScheduleAmount } from "./schedule-ui";
import { toDueItem, toValues, where } from "./shape";

export const metadata: Metadata = { title: "Scheduled payments" };

export default function ScheduledPage() {
  return (
    <>
      <PageTitle eyebrow="bills, pay and transfers that repeat" title="Scheduled" fancy="payments." />
      <Reveal fallback={<ListSkeleton rows={4} />}>
        <Scheduled />
      </Reveal>
    </>
  );
}

async function Scheduled() {
  // Read the session before the clock: Cache Components rejects new Date() ahead of request data.
  const profile = await requireProfile();
  const today = todayIso();
  const [accounts, categories, schedules, due] = await Promise.all([
    getAccounts(profile.id),
    getCategories(profile.id),
    getSchedules(profile.id),
    getDueSchedules(profile.id, today),
  ]);

  const back = (
    <Link href="/transactions" className="label inline-flex items-center gap-1.5 hover:text-ink">
      <ArrowLeft className="size-3.5" aria-hidden /> transactions
    </Link>
  );

  if (accounts.length === 0) {
    return (
      <Empty title="First, an account." body="A scheduled payment comes out of (or goes into) an account. Add one, then come back here.">
        <NewAccountButton className={btn} label="Add an account" />
      </Empty>
    );
  }

  const live = accounts.filter((a) => !a.archivedAt).map((a) => ({ id: a.id, name: a.name }));
  const cats = categories.map((c) => ({ id: c.id, name: c.name, kind: c.kind, icon: c.icon, color: c.color }));
  const active = schedules.filter((s) => s.nextOn);
  const ended = schedules.filter((s) => !s.nextOn);

  const rows = (list: typeof schedules) => (
    <ul className={`${card} rise divide-y divide-line overflow-clip`}>
      {list.map((s) => (
        <li key={s.id}>
          <EditSchedule values={toValues(s, today)} accounts={live} categories={cats} className="wash flex w-full items-start justify-between gap-3 px-4 py-3 text-left sm:px-5">
            <span className="min-w-0">
              <span className="block truncate font-semibold">{s.description}</span>
              {/* The next date leads and the line wraps: on a phone a cut-off line would hide it. */}
              <span className="label mt-0.5 block">
                {[
                  s.nextOn ? `next ${dayLabel(s.nextOn, today).toLowerCase()}` : "ended",
                  repeatLabel(s.every, s.unit),
                  s.remaining != null && s.nextOn ? `${s.remaining} left` : null,
                  where(toDueItem(s)),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <ScheduleAmount item={{ kind: s.kind, amount: s.amount }} currency={profile.currency} />
          </EditSchedule>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        {back}
        <NewScheduleButton accounts={live} categories={cats} today={today} className={btnPrimary} />
      </div>

      {schedules.length === 0 ? (
        <Empty
          title="Nothing scheduled yet."
          body="Add rent, a salary, a subscription or a monthly card payment. When one is due it shows on your overview, and one tap adds it."
        />
      ) : (
        <>
          {due.length > 0 && (
            <section aria-labelledby="due" className={`${card} p-4 sm:p-5`}>
              <h2 id="due" className="label mb-3">
                due now and over the next week
              </h2>
              <DueList items={due.map(toDueItem)} currency={profile.currency} today={today} />
            </section>
          )}
          {active.length > 0 && (
            <section aria-labelledby="all" className="flex flex-col gap-3">
              <h2 id="all" className="label">
                {active.length} scheduled · tap one to change it
              </h2>
              {rows(active)}
            </section>
          )}
          {ended.length > 0 && (
            <section aria-labelledby="ended" className="flex flex-col gap-3 opacity-70">
              <h2 id="ended" className="label">
                ended
              </h2>
              {rows(ended)}
            </section>
          )}
        </>
      )}
    </div>
  );
}
