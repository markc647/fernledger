import type { BalanceDifference, BalancesReport, MonthBalance } from '@/generated/api/report-balances'
import { balanceDiffersMessage, differenceDirection, noBalanceReason } from './balance-check'
import { addMonths } from './budgets'
import { lastDay } from './date-range'
import { formatBalance, formatDate } from './format'

// The balances-over-time Report's data and words, put together in the browser from the API (worker/report-balances.ts, one
// request for each Account). Every number of an Account comes from the API and none is worked out again here, not even the change
// between the opening and the closing balance; this file chooses what to say, and adds the Accounts together (`totalOf`).

export type { BalanceDifference, BalancesReport, MonthBalance }

/** An Account with its Report. */
export type AccountBalances = { accountId: number; accountName: string; accountNumber: string; cutoverDate: string | null; report: BalancesReport }

export type BalancesRequest = { accountId: number; from: string; to: string }

/**
 * Reads the Report of each Account for the dates, one small request each, and keeps the Accounts in the order given. A failed
 * request fails the whole Report: an Account that was not read must never look like one with no balances.
 */
export function loadBalances({
  accounts,
  from,
  to,
  fetchReport,
}: {
  accounts: { id: number; name: string; accountNumber: string; cutoverDate: string | null }[]
  from: string
  to: string
  fetchReport: (request: BalancesRequest) => Promise<BalancesReport>
}): Promise<AccountBalances[]> {
  return Promise.all(
    accounts.map(async ({ id, name, accountNumber, cutoverDate }) => ({
      accountId: id,
      accountName: name,
      accountNumber,
      cutoverDate,
      report: await fetchReport({ accountId: id, from, to }),
    })),
  )
}

/** The Accounts added together at the end of `date`, and what that changed by since the row before. */
export type TotalRow = { date: string; balanceCents: number; changeCents: number }

/**
 * The Accounts added together at the end of each month, from the first month any of them holds to the last date any does, within the
 * dates asked for. Each balance is the API's. Outside the dates it holds an Account counts as it does in net worth
 * (worker/net-worth.ts), so the two agree: before them at the balance its Transactions begin from, after them at its last balance.
 * `notes` names each Account that applies to, and each one left out. Null when no Account holds any of the dates.
 */
export function totalOf(sections: AccountBalances[]): { rows: TotalRow[]; notes: string[] } | null {
  const counted = sections.flatMap(({ accountName, report: { held, heldBalances, opening, rows } }) =>
    held && heldBalances ? [{ accountName, held, heldBalances, opening, months: new Map(rows.map((row) => [row.date.slice(0, 7), row.balanceCents])) }] : [],
  )
  if (counted.length === 0) return null
  const { from, to } = sections[0]!.report
  const firstHeld = counted.map(({ held }) => held.from).reduce((a, b) => (a < b ? a : b))
  const lastHeld = counted.map(({ held }) => held.to).reduce((a, b) => (a > b ? a : b))
  const start = from > firstHeld ? from : firstHeld
  const end = to < lastHeld ? to : lastHeld
  if (start > end) return null

  const outside = ({ held, heldBalances }: (typeof counted)[number], date: string) => (date < held.from ? heldBalances.beforeCents : heldBalances.lastCents)
  const rows: TotalRow[] = []
  let previous = counted.reduce((sum, account) => sum + (account.opening?.balanceCents ?? outside(account, start)), 0)
  for (let month = start.slice(0, 7); month <= end.slice(0, 7); month = addMonths(month, 1)) {
    const monthEnd = `${month}-${lastDay(month)}`
    const date = monthEnd < end ? monthEnd : end
    const balanceCents = counted.reduce((sum, account) => sum + (account.months.get(month) ?? outside(account, date)), 0)
    rows.push({ date, balanceCents, changeCents: balanceCents - previous })
    previous = balanceCents
  }

  const notes = sections.flatMap(({ accountName, report: { held } }) => {
    if (held === null) return [`${accountName} is not in this total, because no balances can be worked out for it.`]
    const about: string[] = []
    if (held.from > rows[0]!.date)
      about.push(`${accountName} has no dates held before ${formatDate(held.from)}, so until then it counts at the balance it had when its Transactions begin. That is an estimate: money that moved into it by then may be counted twice.`)
    if (held.to < end) about.push(`${accountName} has no dates held after ${formatDate(held.to)}, so from then on it counts at its balance on that date.`)
    return about
  })
  return { rows, notes }
}

/** What an Account's section of the Report has to say, before any figures. */
export type Outlook =
  | { kind: 'balances' }
  /** No bank balance can be counted, so nothing can be worked out; `reason` is the Summary's own words for why. */
  | { kind: 'no-balance'; reason: string }
  /** The dates end before the first date held. */
  | { kind: 'before-held'; heldFrom: string }
  /** The dates begin after the last date held. */
  | { kind: 'after-held'; heldTo: string }

export function outlook(report: BalancesReport): Outlook {
  if (report.held === null) return { kind: 'no-balance', reason: noBalanceReason(report.latestStatus) }
  if (report.rows.length > 0) return { kind: 'balances' }
  return report.to < report.held.from ? { kind: 'before-held', heldFrom: report.held.from } : { kind: 'after-held', heldTo: report.held.to }
}

/**
 * What the opening balance is the balance of: the day before the first date held, or the day the dates begin. A date is held when
 * Fernledger has a Transaction or a bank balance for the Account on it, so the first date held is not always a Transaction's.
 */
export function openingLabel(report: BalancesReport) {
  return report.opening?.beforeFirst ? `Before the first date held, ${formatDate(report.held!.from)}` : `At the start of ${formatDate(report.from)}`
}

export const closingLabel = (report: BalancesReport) => `At the end of ${formatDate(report.closing!.date)}`

/** Where the dates held stop short of the dates asked for, so a reader doesn't take the missing months for months with no money in them. */
export function heldNotes(report: BalancesReport, cutoverDate: string | null): string[] {
  const { held } = report
  if (held === null) return []
  const notes: string[] = []
  if (report.from < held.from) notes.push(`The first date held for this Account is ${formatDate(held.from)}, so there are no balances before it.`)
  if (report.to > held.to) {
    notes.push(`The last date held for this Account is ${formatDate(held.to)}, so the Report stops there.`)
    // The Summary makes the same promise for an Account that waits on the bank link (src/components/summary/balances-widget.tsx).
    if (cutoverDate !== null && held.to < cutoverDate && cutoverDate <= report.to)
      notes.push(`From its Cutover Date, ${formatDate(cutoverDate)}, this Account's Transactions will come from the bank link once syncing starts.`)
  }
  return notes
}

/**
 * Where a row's balance comes from: worked out from the Transactions, or also given by the bank that day. The calculated figure is
 * never replaced. When the bank's differs, the row says by how much, so a reader doesn't have to subtract.
 */
export function sourceOf(row: MonthBalance) {
  if (row.bankCents === null) return 'Calculated from the Transactions'
  if (row.bankCents === row.balanceCents) return 'Bank balance'
  const gap = row.balanceCents - row.bankCents
  return `Calculated from the Transactions, ${formatBalance(Math.abs(gap))} ${gap < 0 ? 'less' : 'more'} than the bank's ${formatBalance(row.bankCents)}`
}

/**
 * Whether any row's balance differs from a figure the bank gave for that day. It can be because of a difference that is outside the
 * dates of the Report (a Balance Check that begins on or after the last of them is not listed, but the balances are worked back
 * from the latest bank balance), so the Report must not say the bank agrees while one does.
 */
export const rowsDiffer = (report: BalancesReport) => report.rows.some((row) => row.bankCents !== null && row.bankCents !== row.balanceCents)

/** A Balance Check difference in the Balance Check's own words (src/lib/balance-check.ts, which the Import's result shows too), and the bank balance that found it. */
export function describeDifference(difference: BalanceDifference) {
  return {
    headline: balanceDiffersMessage(difference.differenceCents, difference.since),
    found: `Found in the bank balance of ${formatDate(difference.asOfDate)}.`,
    direction: differenceDirection(difference.differenceCents),
  }
}

/**
 * What the differences mean for the balances above them, which a reader would otherwise have to work out. Every balance is worked back
 * from the latest bank balance, so the ones before a difference's date carry it. When a difference is listed it names its date. When
 * none is listed but a row still differs from the bank's figure (the difference was found after these dates, or a Transaction was added
 * after the bank gave its figure), it says that instead. Null when there is nothing to explain.
 */
export function differencesNote(report: BalancesReport) {
  if (report.differences.length === 1) return `Balances before ${formatDate(report.differences[0]!.asOfDate)} are worked back from the latest bank balance, so they carry this difference.`
  if (report.differences.length > 1) return 'Balances before each of these dates are worked back from the latest bank balance, so they carry the difference found there.'
  if (rowsDiffer(report))
    return "Where a balance above differs from the bank's own figure, it is because every balance is worked back from the latest bank balance, and so carries any difference found after these dates, or a Transaction added after the bank gave its figure."
  return null
}

/**
 * The sentence for when there are no differences to list. It never says more than was compared: a Balance Check that covers part of the
 * dates covers all of its own, so it says how many there are and the dates they span, which can be more than the Report's. It does not
 * say the bank agrees while a row differs from a figure the bank gave (`rowsDiffer`). Null when there are differences.
 */
export function differencesSummary(report: BalancesReport) {
  if (report.differences.length > 0) return null
  const { count, coversFrom, coversTo } = report.checks
  if (count === 0 || coversFrom === null || coversTo === null) return 'No Balance Check covers these dates, so none could find a difference.'
  const span = `${formatDate(coversFrom)} to ${formatDate(coversTo)}`
  if (rowsDiffer(report))
    return count === 1
      ? `No difference was found in the one Balance Check that covers part or all of these dates, which checks ${span}.`
      : `No difference was found in the ${count} Balance Checks that cover part or all of these dates, which together check ${span}.`
  return count === 1
    ? `No difference was found. The one Balance Check that covers part or all of these dates agrees with the bank. It checks ${span}.`
    : `No difference was found. The ${count} Balance Checks that cover part or all of these dates agree with the bank. Together they check ${span}.`
}
