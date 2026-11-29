import { describe, expect, test } from 'vitest';
import { z } from 'zod';

import { db } from '@/db';
import { recordEvent } from '@/lib/history/eventLog';
import { applicationSubject } from '@/lib/waitlist/applications';
import {
	insertApplication,
	insertPartner,
	insertUser,
	partnerLedgerRow,
} from '@/test/db/fixtures';

import {
	activePartnerCount,
	activePartnerRemaining,
	adjustQuota,
	createPartner,
	listPartners,
	partnerBalance,
	partnerForCode,
	redeem,
	redeemersFor,
	rotateCode,
	setDisabled,
} from './partners';

/** Redeem in its own transaction, as lifecycle's submit will call it. */
async function redeemFor(code: string) {
	const { id } = await insertApplication({ status: 'member' });
	return db().transaction((tx) => redeem(tx, { code }, id));
}

describe('createPartner', () => {
	test('writes the Partner and its opening grant together', async () => {
		const { id } = await insertUser();
		const created = await createPartner({
			name: ' STSD ',
			program: 'OSWeave',
			initialGrant: 25,
			actorUserId: id,
		});

		expect(created).toEqual({
			ok: true,
			partner: expect.objectContaining({
				name: 'STSD',
				program: 'OSWeave',
				disabledAt: null,
				createdByUserId: id,
				code: expect.schemaMatching(z.string().regex(/^[\w-]{22}$/)),
			}),
		});
		if (!created.ok) return;
		expect(await partnerBalance(created.partner.id)).toBe(25);
	});

	test.each([0, -3, 1.5, Number.NaN])(
		'refuses an initial grant of %s',
		async (initialGrant) => {
			await expect(
				createPartner({
					name: 'STSD',
					program: 'OSWeave',
					initialGrant,
					actorUserId: null,
				}),
			).resolves.toEqual({ ok: false, reason: 'invalid_input' });
			expect(await listPartners()).toEqual([]);
		},
	);

	test('refuses a blank name or program', async () => {
		await expect(
			createPartner({
				name: '  ',
				program: 'OSWeave',
				initialGrant: 5,
				actorUserId: null,
			}),
		).resolves.toEqual({ ok: false, reason: 'invalid_input' });
	});

	test('gives each Partner its own code', async () => {
		const input = {
			name: 'A',
			program: 'P',
			initialGrant: 1,
			actorUserId: null,
		};
		const [a, b] = await Promise.all([
			createPartner(input),
			createPartner(input),
		]);
		expect(a.ok && b.ok && a.partner.code !== b.partner.code).toBe(true);
	});
});

describe('balance and adjustQuota', () => {
	test('the balance is the sum of every movement', async () => {
		const { id } = await insertPartner({ grant: 10 });
		await expect(adjustQuota(id, 5, 'Second cohort', null)).resolves.toEqual({
			ok: true,
			balance: 15,
		});
		await expect(adjustQuota(id, -4, 'Correction', null)).resolves.toEqual({
			ok: true,
			balance: 11,
		});
		expect(await partnerBalance(id)).toBe(11);
	});

	test('a Partner with no rows has a balance of zero', async () => {
		const { id } = await insertPartner();
		expect(await partnerBalance(id)).toBe(0);
	});

	test('refuses to take the balance below zero, and can take it to zero', async () => {
		const { id } = await insertPartner({ grant: 3 });
		await expect(adjustQuota(id, -4, 'Too much', null)).resolves.toEqual({
			ok: false,
			reason: 'below_zero',
		});
		expect(await partnerBalance(id)).toBe(3);
		await expect(adjustQuota(id, -3, 'All of it', null)).resolves.toEqual({
			ok: true,
			balance: 0,
		});
	});

	test('has no cap on how large an adjustment is', async () => {
		const { id } = await insertPartner({ grant: 1 });
		await expect(adjustQuota(id, 500, 'Big cohort', null)).resolves.toEqual({
			ok: true,
			balance: 501,
		});
	});

	test.each([0, 1.5, Number.NaN])('refuses a delta of %s', async (delta) => {
		const { id } = await insertPartner({ grant: 1 });
		await expect(adjustQuota(id, delta, 'x', null)).resolves.toEqual({
			ok: false,
			reason: 'invalid_delta',
		});
	});

	test('requires a reason', async () => {
		const { id } = await insertPartner({ grant: 1 });
		await expect(adjustQuota(id, 1, '   ', null)).resolves.toEqual({
			ok: false,
			reason: 'reason_required',
		});
	});

	test('reports an unknown Partner', async () => {
		await expect(
			adjustQuota('018f0000-0000-7000-8000-000000000000', 1, 'x', null),
		).resolves.toEqual({ ok: false, reason: 'not_found' });
	});
});

describe('rotateCode', () => {
	test('the new code resolves and the old one does not', async () => {
		const { id, code } = await insertPartner({ grant: 2 });
		const rotated = await rotateCode(id, null);

		expect(rotated).toEqual({ ok: true, code: expect.any(String) });
		if (!rotated.ok) return;
		expect(rotated.code).not.toBe(code);
		await expect(partnerForCode(code)).resolves.toBeNull();
		await expect(partnerForCode(rotated.code)).resolves.toMatchObject({
			partner: { id },
			remaining: 2,
		});
	});

	test('the old code can no longer be redeemed', async () => {
		const { id, code } = await insertPartner({ grant: 2 });
		await rotateCode(id, null);
		await expect(redeemFor(code)).resolves.toEqual({
			ok: false,
			reason: 'inactive',
		});
		expect(await partnerBalance(id)).toBe(2);
	});

	test('reports an unknown Partner', async () => {
		await expect(
			rotateCode('018f0000-0000-7000-8000-000000000000', null),
		).resolves.toEqual({ ok: false, reason: 'not_found' });
	});
});

describe('setDisabled and partnerForCode', () => {
	test('an unknown code resolves to null', async () => {
		await expect(partnerForCode('nope')).resolves.toBeNull();
	});

	test('a Partner with quota is active', async () => {
		const { code } = await insertPartner({ grant: 1 });
		await expect(partnerForCode(code)).resolves.toMatchObject({
			remaining: 1,
			active: true,
		});
	});

	test('disabling switches the link off and enabling brings it back, code and ledger intact', async () => {
		const { id, code } = await insertPartner({ grant: 4 });

		await expect(setDisabled(id, true, null)).resolves.toEqual({ ok: true });
		await expect(partnerForCode(code)).resolves.toMatchObject({
			partner: { disabledAt: expect.any(Date) },
			remaining: 4,
			active: false,
		});
		expect(await activePartnerCount()).toBe(0);

		await expect(setDisabled(id, false, null)).resolves.toEqual({ ok: true });
		await expect(partnerForCode(code)).resolves.toMatchObject({
			partner: { disabledAt: null },
			remaining: 4,
			active: true,
		});
		expect(await activePartnerCount()).toBe(1);
	});

	test('sums remaining quota across active Partners only', async () => {
		await insertPartner({ grant: 5 });
		const b = await insertPartner({ grant: 3 });
		await insertPartner({ grant: 7, disabledAt: new Date() });
		await adjustQuota(b.id, -1, 'Spent elsewhere', null);

		expect(await activePartnerRemaining()).toBe(7);
	});

	test('an exhausted Partner is inactive but still resolves', async () => {
		const { id, code } = await insertPartner({ grant: 1 });
		await adjustQuota(id, -1, 'Spent elsewhere', null);
		await expect(partnerForCode(code)).resolves.toMatchObject({
			remaining: 0,
			active: false,
		});
	});

	test('reports an unknown Partner', async () => {
		await expect(
			setDisabled('018f0000-0000-7000-8000-000000000000', true, null),
		).resolves.toEqual({ ok: false, reason: 'not_found' });
	});
});

describe('redeem', () => {
	test('spends one slot and names the application', async () => {
		const { id, code } = await insertPartner({ grant: 2 });
		const result = await redeemFor(code);

		expect(result).toMatchObject({ ok: true, partner: { id } });
		expect(await partnerBalance(id)).toBe(1);
	});

	test('can redeem by Partner id', async () => {
		const { id } = await insertPartner({ grant: 1 });
		const application = await insertApplication({ status: 'member' });
		const result = await db().transaction((tx) =>
			redeem(tx, { partnerId: id }, application.id),
		);
		expect(result).toMatchObject({ ok: true });
	});

	test('is inactive when disabled, exhausted or unknown, and spends nothing', async () => {
		const disabled = await insertPartner({ grant: 3 });
		await setDisabled(disabled.id, true, null);
		const empty = await insertPartner();

		for (const code of [disabled.code, empty.code, 'unknown']) {
			await expect(redeemFor(code)).resolves.toEqual({
				ok: false,
				reason: 'inactive',
			});
		}
		expect(await partnerBalance(disabled.id)).toBe(3);
		expect(await partnerBalance(empty.id)).toBe(0);
	});

	test('rolls back with the caller transaction', async () => {
		const { id, code } = await insertPartner({ grant: 1 });
		const application = await insertApplication({ status: 'member' });

		await expect(
			db().transaction(async (tx) => {
				await redeem(tx, { code }, application.id);
				throw new Error('later step failed');
			}),
		).rejects.toThrow('later step failed');
		expect(await partnerBalance(id)).toBe(1);
	});

	// PGlite is one session (docs/testing.md), so two transactions cannot be
	// staged against each other; the FOR UPDATE in `redeem` is not exercised
	// here, only the check it protects.
	test('never overspends: the second redeem of the last slot is refused', async () => {
		const { id, code } = await insertPartner({ grant: 1 });

		await expect(redeemFor(code)).resolves.toMatchObject({ ok: true });
		await expect(redeemFor(code)).resolves.toEqual({
			ok: false,
			reason: 'inactive',
		});
		expect(await partnerBalance(id)).toBe(0);
	});

	test('refuses a second redeem for the same application', async () => {
		const { code } = await insertPartner({ grant: 3 });
		const { id: applicationId } = await insertApplication({
			status: 'member',
		});
		await db().transaction((tx) => redeem(tx, { code }, applicationId));

		await expect(
			db().transaction((tx) => redeem(tx, { code }, applicationId)),
		).rejects.toMatchObject({
			cause: { constraint: 'partner_quota_ledger_redeem_idx' },
		});
	});
});

describe('listPartners and redeemersFor', () => {
	test('lists each Partner with its remaining quota', async () => {
		const a = await insertPartner({ grant: 5 });
		const b = await insertPartner();
		await redeemFor(a.code);

		const rows = await listPartners();
		expect(
			Object.fromEntries(rows.map((row) => [row.id, row.remaining])),
		).toEqual({ [a.id]: 4, [b.id]: 0 });
	});

	test('names who redeemed, most recent first', async () => {
		const { id, code } = await insertPartner({ grant: 3 });
		const first = await insertApplication({
			name: 'Ada',
			email: 'ada@example.test',
			status: 'member',
		});
		const second = await insertApplication({
			name: 'Grace',
			email: 'grace@example.test',
			status: 'member',
		});
		await db().transaction((tx) => redeem(tx, { code }, first.id));
		await db().transaction((tx) => redeem(tx, { code }, second.id));
		await adjustQuota(id, 1, 'Not a redeemer', null);

		expect(await redeemersFor(id)).toEqual([
			{
				applicationId: second.id,
				name: 'Grace',
				email: 'grace@example.test',
				redeemedAt: expect.any(Date),
				welcome: 'unknown',
			},
			{
				applicationId: first.id,
				name: 'Ada',
				email: 'ada@example.test',
				redeemedAt: expect.any(Date),
				welcome: 'unknown',
			},
		]);
	});

	test('reports the latest partner welcome send per redeemer', async () => {
		const { id, code } = await insertPartner({ grant: 3 });
		const sent = await insertApplication({ status: 'member' });
		const failed = await insertApplication({ status: 'member' });
		const retried = await insertApplication({ status: 'member' });
		for (const app of [sent, failed, retried]) {
			await db().transaction((tx) => redeem(tx, { code }, app.id));
		}
		const record = (
			applicationId: string,
			type: 'email_sent' | 'email_failed',
			body: string,
		) => recordEvent(applicationSubject(applicationId), { type, body });
		await record(
			sent.id,
			'email_sent',
			'Partner welcome email to a@example.test',
		);
		await record(
			failed.id,
			'email_failed',
			'Partner welcome email to b@example.test failed: nope',
		);
		await record(
			retried.id,
			'email_failed',
			'Partner welcome email to c@example.test failed: nope',
		);
		await record(
			retried.id,
			'email_sent',
			'Partner welcome re-sent to c@example.test',
		);
		// An unrelated email must not read as the welcome.
		await record(failed.id, 'email_sent', 'Coffee invite to b@example.test');

		const byId = Object.fromEntries(
			(await redeemersFor(id)).map((row) => [row.applicationId, row.welcome]),
		);
		expect(byId).toEqual({
			[sent.id]: 'sent',
			[failed.id]: 'failed',
			[retried.id]: 'sent',
		});
	});
});

describe('partner_quota_ledger constraints', () => {
	test.each([
		['grant', 0],
		['grant', -1],
		['redeem', 1],
		['redeem', -2],
		['adjust', 0],
	] as const)('refuses %s with a delta of %i', async (reason, delta) => {
		const { id } = await insertPartner();
		const key =
			reason === 'redeem'
				? { applicationId: (await insertApplication()).id }
				: {};

		await expect(
			partnerLedgerRow({ partnerId: id, delta, reason, ...key }),
		).rejects.toMatchObject({
			cause: { constraint: 'partner_quota_ledger_sign_by_reason' },
		});
	});

	test('a redeem must name its application', async () => {
		const { id } = await insertPartner();
		await expect(
			partnerLedgerRow({ partnerId: id, delta: -1, reason: 'redeem' }),
		).rejects.toMatchObject({
			cause: { constraint: 'partner_quota_ledger_reason_keys' },
		});
	});

	test.each(['grant', 'adjust'] as const)(
		'%s must not name an application',
		async (reason) => {
			const { id } = await insertPartner();
			const { id: applicationId } = await insertApplication();
			await expect(
				partnerLedgerRow({ partnerId: id, delta: 1, reason, applicationId }),
			).rejects.toMatchObject({
				cause: { constraint: 'partner_quota_ledger_reason_keys' },
			});
		},
	);
});
