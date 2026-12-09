import { randomBytes } from 'crypto';

import { and, desc, eq, inArray, isNull, like, sql } from 'drizzle-orm';

import {
	applicationEvent,
	db,
	membershipApplication,
	partner,
	partnerQuotaLedger,
	type Database,
	type Partner,
	type PartnerQuotaMovement,
	type Transaction,
	user,
} from '@/db';
import { isId } from '@/db/ids';
import { countRows } from '@/lib/admin/pagedList';
import {
	history,
	recordEvent,
	type HistoryEntry,
	type PartnerSubject,
} from '@/lib/history/eventLog';

/**
 * Partners and their quota. Every write to `partner` and
 * `partner_quota_ledger` comes through here (the docs/adr/0011 pattern).
 */

type Executor = Database | Transaction;

/** The ledger's `delta` is a PostgreSQL integer. */
const fitsInteger = (n: number) =>
	Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;

/** 22 URL-safe characters (128 bits), readable so the link can be copied again. */
const newCode = () => randomBytes(16).toString('base64url');

/** `sum()` is numeric, which the pg driver returns as a string. */
const quotaSum = () => sql<string | null>`sum(${partnerQuotaLedger.delta})`;
const asCount = (total: string | null | undefined) => Number(total ?? 0);

/** The Subject a Partner's link changes are recorded and read against. */
export function partnerSubject(id: string): PartnerSubject {
	return { kind: 'partner', id };
}

/** A blank reason is no reason. */
const cleanReason = (reason?: string | null) => reason?.trim() || null;

/** How many Partner Links are enabled (not disabled), whatever their quota. */
export async function enabledPartnerCount(): Promise<number> {
	return countRows(partner, isNull(partner.disabledAt));
}

/** Remaining quota summed across every Partner whose link is enabled. */
export async function enabledPartnerRemaining(): Promise<number> {
	const [row] = await db()
		.select({ total: quotaSum() })
		.from(partnerQuotaLedger)
		.innerJoin(partner, eq(partner.id, partnerQuotaLedger.partnerId))
		.where(isNull(partner.disabledAt));

	return asCount(row?.total);
}

/** Remaining quota: `SUM(delta)`, 0 for a Partner with no rows yet. */
export async function partnerBalance(
	partnerId: string,
	executor: Executor = db(),
): Promise<number> {
	const [row] = await executor
		.select({ total: quotaSum() })
		.from(partnerQuotaLedger)
		.where(eq(partnerQuotaLedger.partnerId, partnerId));

	return asCount(row?.total);
}

export type CreatedPartner =
	{ ok: true; partner: Partner } | { ok: false; reason: 'invalid_input' };

/** The Partner and its opening `grant` row, in one transaction. */
export async function createPartner(input: {
	name: string;
	initialGrant: number;
	actorUserId: string | null;
}): Promise<CreatedPartner> {
	const name = input.name.trim();
	if (!name || !fitsInteger(input.initialGrant) || input.initialGrant < 1) {
		return { ok: false, reason: 'invalid_input' };
	}

	return db().transaction(async (tx) => {
		const [row] = await tx
			.insert(partner)
			.values({
				name,
				code: newCode(),
				createdByUserId: input.actorUserId,
			})
			.returning();

		await recordEvent(
			partnerSubject(row.id),
			{ type: 'created', actorUserId: input.actorUserId },
			tx,
		);

		await tx.insert(partnerQuotaLedger).values({
			partnerId: row.id,
			delta: input.initialGrant,
			reason: 'grant',
			actorUserId: input.actorUserId,
			body: 'Initial grant',
		});

		return { ok: true, partner: row } as const;
	});
}

export type Rotated =
	{ ok: true; code: string } | { ok: false; reason: 'not_found' };

/** Replace the code; the old one stops resolving at once. */
export async function rotateCode(
	partnerId: string,
	actorUserId: string | null,
	reason?: string | null,
): Promise<Rotated> {
	return db().transaction(async (tx) => {
		const [row] = await tx
			.update(partner)
			.set({ code: newCode(), updatedAt: new Date() })
			.where(eq(partner.id, partnerId))
			.returning({ code: partner.code });
		if (!row) return { ok: false, reason: 'not_found' } as const;

		await recordEvent(
			partnerSubject(partnerId),
			{ type: 'link_rotated', actorUserId, body: cleanReason(reason) },
			tx,
		);

		return { ok: true, code: row.code } as const;
	});
}

/**
 * Switch the link off or on; keeps the code and the ledger. A call that
 * changes nothing writes nothing, History included. `reason` is kept only
 * when disabling.
 */
export async function setDisabled(
	partnerId: string,
	disabled: boolean,
	actorUserId: string | null,
	reason?: string | null,
): Promise<{ ok: true } | { ok: false; reason: 'not_found' }> {
	return db().transaction(async (tx) => {
		const [held] = await tx
			.select({ disabledAt: partner.disabledAt })
			.from(partner)
			.where(eq(partner.id, partnerId))
			.for('update');
		if (!held) return { ok: false, reason: 'not_found' } as const;
		if ((held.disabledAt !== null) === disabled) return { ok: true } as const;

		await tx
			.update(partner)
			.set({
				disabledAt: disabled ? new Date() : null,
				updatedAt: new Date(),
			})
			.where(eq(partner.id, partnerId));

		await recordEvent(
			partnerSubject(partnerId),
			{
				type: disabled ? 'link_disabled' : 'link_enabled',
				actorUserId,
				body: disabled ? cleanReason(reason) : null,
			},
			tx,
		);

		return { ok: true } as const;
	});
}

export type Adjusted =
	| { ok: true; balance: number }
	| {
			ok: false;
			reason: 'invalid_delta' | 'reason_required' | 'not_found' | 'below_zero';
	  };

/**
 * A maintainer's correction, as a row. The balance is read under
 * `SELECT … FOR UPDATE` on the Partner's row so a redeem or another
 * adjustment cannot slip between the check and the write.
 */
export async function adjustQuota(
	partnerId: string,
	delta: number,
	reason: string,
	actorUserId: string | null,
): Promise<Adjusted> {
	if (!fitsInteger(delta) || delta === 0) {
		return { ok: false, reason: 'invalid_delta' };
	}
	const body = reason.trim();
	if (!body) return { ok: false, reason: 'reason_required' };

	return db().transaction(async (tx) => {
		const [held] = await tx
			.select({ id: partner.id })
			.from(partner)
			.where(eq(partner.id, partnerId))
			.for('update');
		if (!held) return { ok: false, reason: 'not_found' } as const;

		const balance = await partnerBalance(partnerId, tx);
		if (balance + delta < 0)
			return { ok: false, reason: 'below_zero' } as const;

		await tx.insert(partnerQuotaLedger).values({
			partnerId,
			delta,
			reason: 'adjust',
			actorUserId,
			body,
		});

		return { ok: true, balance: balance + delta } as const;
	});
}

/** Null for an id that is not one, rather than a thrown 22P02. */
export async function getPartner(id: string): Promise<Partner | null> {
	if (!isId(id)) return null;

	const [row] = await db().select().from(partner).where(eq(partner.id, id));
	return row ?? null;
}

/** Names by id, for a list that labels each row with its Partner. */
export async function partnerNames(
	ids: readonly string[],
): Promise<Record<string, string>> {
	if (ids.length === 0) return {};

	const rows = await db()
		.select({ id: partner.id, name: partner.name })
		.from(partner)
		.where(inArray(partner.id, [...ids]));

	return Object.fromEntries(rows.map((row) => [row.id, row.name]));
}

export type PartnerLink = {
	partner: Partner;
	remaining: number;
	/** Not disabled and with a slot left: the link shows the form. */
	active: boolean;
};

/** Non-consuming: what /join needs to decide between the form and "no longer active". */
export async function partnerForCode(
	code: string,
): Promise<PartnerLink | null> {
	// One statement, so `active` comes from a single snapshot.
	const [row] = await db()
		.select({
			partner,
			total: sql<string>`coalesce((select sum(${partnerQuotaLedger.delta}) from ${partnerQuotaLedger} where ${partnerQuotaLedger.partnerId} = ${partner.id}), 0)`,
		})
		.from(partner)
		.where(eq(partner.code, code));
	if (!row) return null;

	const remaining = asCount(row.total);
	return {
		partner: row.partner,
		remaining,
		active: row.partner.disabledAt === null && remaining > 0,
	};
}

export type Redeemed = { ok: true } | { ok: false; reason: 'exhausted' };

/**
 * Spend one slot on `applicationId`, in the caller's transaction so the slot
 * is only spent if the application is written with it. The caller must hold
 * the Partner's row `FOR UPDATE` (as `joinThroughPartner` does), which is what
 * stops two submissions overspending the last slot.
 */
export async function redeem(
	tx: Transaction,
	partnerId: string,
	applicationId: string,
): Promise<Redeemed> {
	if ((await partnerBalance(partnerId, tx)) < 1) {
		return { ok: false, reason: 'exhausted' };
	}

	await tx.insert(partnerQuotaLedger).values({
		partnerId,
		delta: -1,
		reason: 'redeem',
		applicationId,
	});

	return { ok: true };
}

export type PartnerRow = Partner & { remaining: number; redeemedCount: number };

/** Every Partner with its remaining quota and redeemer count, newest first. */
export async function listPartners(): Promise<PartnerRow[]> {
	const balances = db()
		.select({
			partnerId: partnerQuotaLedger.partnerId,
			total: quotaSum().as('total'),
			// The rows `redeemersFor` lists on the detail page.
			redeemed:
				sql<string>`count(*) filter (where ${partnerQuotaLedger.reason} = 'redeem')`.as(
					'redeemed',
				),
		})
		.from(partnerQuotaLedger)
		.groupBy(partnerQuotaLedger.partnerId)
		.as('balances');

	const rows = await db()
		.select({
			partner,
			total: balances.total,
			redeemed: balances.redeemed,
		})
		.from(partner)
		.leftJoin(balances, eq(balances.partnerId, partner.id))
		.orderBy(desc(partner.createdAt), desc(partner.id));

	return rows.map((row) => ({
		...row.partner,
		remaining: asCount(row.total),
		redeemedCount: asCount(row.redeemed),
	}));
}

export type WelcomeOutcome = 'sent' | 'failed' | 'unknown';

/**
 * How History names a partner welcome send; `redeemersFor` finds them by it
 * because an event records only email-vs-notification, not which template.
 */
export const PARTNER_WELCOME = 'Partner welcome';

export type Redeemer = {
	applicationId: string;
	name: string;
	email: string;
	redeemedAt: Date;
	/** The latest partner welcome send in History: `unknown` when none is recorded. */
	welcome: WelcomeOutcome;
};

export type LedgerRow = Pick<
	PartnerQuotaMovement,
	'id' | 'delta' | 'reason' | 'body' | 'createdAt' | 'applicationId'
> & { actorName: string | null; redeemerName: string | null };

/** A Partner's quota movements, newest first, with who made each by hand or redeemed it. */
export async function partnerLedger(partnerId: string): Promise<LedgerRow[]> {
	return db()
		.select({
			id: partnerQuotaLedger.id,
			delta: partnerQuotaLedger.delta,
			reason: partnerQuotaLedger.reason,
			body: partnerQuotaLedger.body,
			createdAt: partnerQuotaLedger.createdAt,
			applicationId: partnerQuotaLedger.applicationId,
			actorName: user.name,
			redeemerName: membershipApplication.name,
		})
		.from(partnerQuotaLedger)
		.leftJoin(user, eq(user.id, partnerQuotaLedger.actorUserId))
		.leftJoin(
			membershipApplication,
			eq(membershipApplication.id, partnerQuotaLedger.applicationId),
		)
		.where(eq(partnerQuotaLedger.partnerId, partnerId))
		.orderBy(desc(partnerQuotaLedger.createdAt), desc(partnerQuotaLedger.id));
}

/** Who spent this Partner's slots, most recent first, with how their welcome email went. */
export async function redeemersFor(partnerId: string): Promise<Redeemer[]> {
	const rows = await db()
		.select({
			applicationId: membershipApplication.id,
			name: membershipApplication.name,
			email: membershipApplication.email,
			redeemedAt: partnerQuotaLedger.createdAt,
		})
		.from(partnerQuotaLedger)
		.innerJoin(
			membershipApplication,
			eq(membershipApplication.id, partnerQuotaLedger.applicationId),
		)
		.where(
			and(
				eq(partnerQuotaLedger.partnerId, partnerId),
				eq(partnerQuotaLedger.reason, 'redeem'),
			),
		)
		.orderBy(desc(partnerQuotaLedger.createdAt), desc(partnerQuotaLedger.id));
	if (rows.length === 0) return [];

	// Newest first, so the first event seen per application is its latest send.
	const events = await db()
		.select({
			applicationId: applicationEvent.applicationId,
			type: applicationEvent.type,
		})
		.from(applicationEvent)
		.where(
			and(
				inArray(
					applicationEvent.applicationId,
					rows.map((row) => row.applicationId),
				),
				inArray(applicationEvent.type, ['email_sent', 'email_failed']),
				like(applicationEvent.body, `${PARTNER_WELCOME}%`),
			),
		)
		.orderBy(desc(applicationEvent.createdAt), desc(applicationEvent.id));

	const latest = new Map<string, WelcomeOutcome>();
	for (const event of events) {
		if (!latest.has(event.applicationId)) {
			latest.set(
				event.applicationId,
				event.type === 'email_sent' ? 'sent' : 'failed',
			);
		}
	}

	return rows.map((row) => ({
		...row,
		welcome: latest.get(row.applicationId) ?? 'unknown',
	}));
}

export type PartnerHistoryRow =
	| ({ kind: 'quota' } & LedgerRow)
	| ({ kind: 'event' } & HistoryEntry<PartnerSubject>);

/**
 * Quota movements and link events as one list, newest first. A `created`
 * event shares its transaction's timestamp with the opening grant and is the
 * oldest thing that happened, so it sorts last on a tie.
 */
export async function partnerHistory(
	partnerId: string,
): Promise<PartnerHistoryRow[]> {
	const [ledger, events] = await Promise.all([
		partnerLedger(partnerId),
		history(partnerSubject(partnerId)),
	]);

	const rows: PartnerHistoryRow[] = [
		...ledger.map((row) => ({ kind: 'quota' as const, ...row })),
		...events.map((row) => ({ kind: 'event' as const, ...row })),
	];
	const isCreated = (row: PartnerHistoryRow) =>
		row.kind === 'event' && row.type === 'created';

	return rows.sort(
		(a, b) =>
			b.createdAt.getTime() - a.createdAt.getTime() ||
			Number(isCreated(a)) - Number(isCreated(b)) ||
			b.id.localeCompare(a.id),
	);
}
