import type { Metadata } from "next";
import Link from "next/link";
import { CalendarClock } from "lucide-react";
import { requireProfile } from "@/lib/core/auth";
import { PageTitle } from "../../_components/page-title";
import { Reveal } from "../../_components/reveal";
import { btn } from "../../_components/styles";
import { TransactionsLoading, TransactionsSection, readSearch } from "./section";

export const metadata: Metadata = { title: "Transactions" };

export default function TransactionsPage({ searchParams }: PageProps<"/transactions">) {
  return (
    <>
      <PageTitle eyebrow="money in, money out" title="Every" fancy="transaction.">
        <Link href="/transactions/scheduled" className={btn}>
          <CalendarClock className="size-3.5" aria-hidden /> scheduled
        </Link>
      </PageTitle>
      <Reveal fallback={<TransactionsLoading />}>
        <Transactions searchParams={searchParams} />
      </Reveal>
    </>
  );
}

async function Transactions({ searchParams }: { searchParams: PageProps<"/transactions">["searchParams"] }) {
  // Read the session before the clock: Cache Components rejects new Date() ahead of request data.
  const profile = await requireProfile();
  return <TransactionsSection profile={profile} s={readSearch(await searchParams)} base="/transactions" />;
}
