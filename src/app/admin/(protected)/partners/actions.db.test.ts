import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';

import { db, partner, partnerEvent, partnerQuotaLedger } from '@/db';
import { partnerBalance } from '@/lib/partners/partners';
import { joinThroughPartner } from '@/lib/waitlist/lifecycle';
import { insertApplication, insertPartner } from '@/test/db/fixtures';
import { NOT_FOUND } from '@/test/next';
import { MAYBE_SENT, NOT_SENT, SENT } from '@/test/outbound';
import { sendEmail } from '@/test/mocks/spies';
import { signInAs } from '@/test/session';

import {
	adjustPartnerQuota,
	createPartner,
	resendWelcome,
	rotatePartnerLink,
	setPartnerDisabled,
} from './actions';

async function partnerRow(id: string) {
	const [row] = await db().select().from(partner).where(eq(partner.id, id));
	return row;
}

async function ledgerOf(partnerId: string) {
	return db()
		.select({
			delta: partnerQuotaLedger.delta,
			reason: partnerQuotaLedger.reason,
			body: partnerQuotaLedger.body,
			actorUserId: partnerQuotaLedger.actorUserId,
		})
		.from(partnerQuotaLedger)
		.where(eq(partnerQuotaLedger.partnerId, partnerId));
}

async function eventsOf(partnerId: string) {
	return db()
		.select({
			type: partnerEvent.type,
			body: partnerEvent.body,
			actorUserId: partnerEvent.actorUserId,
		})
		.from(partnerEvent)
		.where(eq(partnerEvent.partnerId, partnerId))
		.orderBy(partnerEvent.createdAt, partnerEvent.id);
}

const failure = z.object({ ok: z.literal(false), message: z.string() });

beforeEach(async () => {
	sendEmail.mockResolvedValue(SENT);
	vi.stubEnv('URL', 'https://virtualcoffee.io');
	await signInAs('partner_manager');
});

describe('every action', () => {
	test('is refused without partners:manage', async () => {
		const { id, code } = await insertPartner({ grant: 3 });
		const { id: memberId } = await insertApplication({ status: 'member' });
		await signInAs('waitlist_reviewer');

		for (const act of [
			() => createPartner('STSD', 5),
			() => rotatePartnerLink(id),
			() => setPartnerDisabled(id, true),
			() => adjustPartnerQuota(id, 1, 'why'),
			() => resendWelcome(id, memberId),
		]) {
			await expect(act()).rejects.toMatchObject(NOT_FOUND);
		}

		await expect(partnerRow(id)).resolves.toMatchObject({
			code,
			disabledAt: null,
		});
		await expect(partnerBalance(id)).resolves.toBe(3);
		expect(sendEmail).not.toHaveBeenCalled();
	});

	test('an admin is allowed', async () => {
		await signInAs('admin');
		await expect(createPartner('STSD', 5)).resolves.toMatchObject({
			ok: true,
		});
	});
});

describe('createPartner', () => {
	test('writes the partner and its opening grant, by the actor', async () => {
		const actor = await signInAs('partner_manager');

		await expect(createPartner('  STSD ', 5)).resolves.toEqual({
			ok: true,
			message: 'STSD added.',
		});

		const [row] = await db()
			.select()
			.from(partner)
			.where(eq(partner.name, 'STSD'));
		expect(row).toMatchObject({
			createdByUserId: actor.userId,
			disabledAt: null,
		});
		await expect(ledgerOf(row.id)).resolves.toEqual([
			{
				delta: 5,
				reason: 'grant',
				body: 'Initial grant',
				actorUserId: actor.userId,
			},
		]);
	});

	test.each([
		['a blank name', ' ', 5],
		['a grant of zero', 'STSD', 0],
		['a fractional grant', 'STSD', 1.5],
		['a negative grant', 'STSD', -2],
	])('refuses %s', async (_label, name, grant) => {
		await expect(createPartner(name, grant)).resolves.toEqual(
			expect.schemaMatching(failure),
		);
		await expect(db().select().from(partner)).resolves.toEqual([]);
	});
});

describe('rotatePartnerLink', () => {
	test('replaces the code', async () => {
		const { id, code } = await insertPartner({ grant: 1 });

		await expect(rotatePartnerLink(id)).resolves.toMatchObject({ ok: true });

		const after = await partnerRow(id);
		expect(after.code).not.toBe(code);
	});

	test('records the session user and the trimmed reason', async () => {
		const actor = await signInAs('partner_manager');
		const { id } = await insertPartner({ grant: 1 });

		await rotatePartnerLink(id, '  Leaked in a channel ');

		await expect(eventsOf(id)).resolves.toEqual([
			{
				type: 'link_rotated',
				body: 'Leaked in a channel',
				actorUserId: actor.userId,
			},
		]);
	});

	test('refuses a reason over 500 characters and changes nothing', async () => {
		const { id, code } = await insertPartner({ grant: 1 });

		await expect(rotatePartnerLink(id, 'x'.repeat(501))).resolves.toEqual(
			expect.schemaMatching(failure),
		);
		expect((await partnerRow(id)).code).toBe(code);
		await expect(eventsOf(id)).resolves.toEqual([]);
	});

	test('an unknown or malformed id is a soft failure', async () => {
		const gone = {
			ok: false,
			message: 'That partner no longer exists.',
		};
		await expect(rotatePartnerLink('not-an-id')).resolves.toEqual(gone);
		await expect(
			rotatePartnerLink('0199404c-2c5e-7000-8000-000000000000'),
		).resolves.toEqual(gone);
	});
});

describe('setPartnerDisabled', () => {
	test('switches the link off and on, keeping the code', async () => {
		const { id, code } = await insertPartner({ grant: 1 });

		await expect(setPartnerDisabled(id, true)).resolves.toEqual({
			ok: true,
			message: 'Link disabled.',
		});
		const off = await partnerRow(id);
		expect(off.disabledAt).toBeInstanceOf(Date);
		expect(off.code).toBe(code);

		await expect(setPartnerDisabled(id, false)).resolves.toEqual({
			ok: true,
			message: 'Link enabled.',
		});
		expect((await partnerRow(id)).disabledAt).toBeNull();
	});

	test('records the session user and the reason on a disable', async () => {
		const actor = await signInAs('partner_manager');
		const { id } = await insertPartner({ grant: 1 });

		await setPartnerDisabled(id, true, 'Cohort finished');
		await setPartnerDisabled(id, false);

		await expect(eventsOf(id)).resolves.toEqual([
			{
				type: 'link_disabled',
				body: 'Cohort finished',
				actorUserId: actor.userId,
			},
			{ type: 'link_enabled', body: null, actorUserId: actor.userId },
		]);
	});

	test('an unknown id is a soft failure', async () => {
		await expect(setPartnerDisabled('not-an-id', true)).resolves.toEqual(
			expect.schemaMatching(failure),
		);
	});
});

describe('adjustPartnerQuota', () => {
	test('adds and removes quota as ledger rows with the reason and actor', async () => {
		const actor = await signInAs('partner_manager');
		const { id } = await insertPartner({ grant: 2 });

		await expect(adjustPartnerQuota(id, 3, ' Second cohort ')).resolves.toEqual(
			{ ok: true, message: 'Added 3. 5 remaining.' },
		);
		await expect(adjustPartnerQuota(id, -1, 'Typo')).resolves.toEqual({
			ok: true,
			message: 'Removed 1. 4 remaining.',
		});

		await expect(partnerBalance(id)).resolves.toBe(4);
		const rows = await ledgerOf(id);
		expect(rows).toContainEqual({
			delta: 3,
			reason: 'adjust',
			body: 'Second cohort',
			actorUserId: actor.userId,
		});
	});

	test('refuses what the ledger would refuse, writing nothing', async () => {
		const { id } = await insertPartner({ grant: 2 });

		await expect(adjustPartnerQuota(id, 0, 'why')).resolves.toEqual({
			ok: false,
			message: 'Give a whole number of members, not zero.',
		});
		await expect(adjustPartnerQuota(id, 1.5, 'why')).resolves.toEqual(
			expect.schemaMatching(failure),
		);
		await expect(adjustPartnerQuota(id, 1, '  ')).resolves.toEqual({
			ok: false,
			message: 'Say why — the ledger is the audit trail.',
		});
		await expect(adjustPartnerQuota(id, -3, 'too many')).resolves.toEqual({
			ok: false,
			message: 'That would take the remaining quota below zero.',
		});
		await expect(
			adjustPartnerQuota('0199404c-2c5e-7000-8000-000000000000', 1, 'why'),
		).resolves.toEqual({
			ok: false,
			message: 'That partner no longer exists.',
		});
		await expect(adjustPartnerQuota('not-an-id', 1, 'why')).resolves.toEqual(
			expect.schemaMatching(failure),
		);

		await expect(partnerBalance(id)).resolves.toBe(2);
		await expect(ledgerOf(id)).resolves.toHaveLength(1);
	});
});

describe('resendWelcome', () => {
	async function joined(code: string) {
		const outcome = await joinThroughPartner(
			{ name: 'Ada Lovelace', email: 'ada@example.test', interaction: 12 },
			code,
		);
		if (outcome.kind !== 'joined') throw new Error('did not join');
		sendEmail.mockClear();
		return outcome.applicationId;
	}

	test('sends the welcome again to a member who joined through this partner', async () => {
		const { id, code } = await insertPartner({ grant: 1 });
		const applicationId = await joined(code);

		await expect(resendWelcome(id, applicationId)).resolves.toEqual({
			ok: true,
			message: 'Welcome re-sent to ada@example.test.',
		});
		expect(sendEmail).toHaveBeenCalledOnce();
	});

	test('a failed send says whether the email went', async () => {
		const { id, code } = await insertPartner({ grant: 1 });
		const applicationId = await joined(code);

		sendEmail.mockResolvedValue(NOT_SENT);
		await expect(resendWelcome(id, applicationId)).resolves.toMatchObject({
			ok: false,
			emailSent: false,
		});

		sendEmail.mockResolvedValue(MAYBE_SENT);
		await expect(resendWelcome(id, applicationId)).resolves.toMatchObject({
			ok: false,
			emailSent: 'unknown',
		});
	});

	test('refuses an application that is not this partner’s', async () => {
		const mine = await insertPartner({ grant: 1 });
		const other = await insertPartner({ grant: 1 });
		const applicationId = await joined(other.code);

		await expect(resendWelcome(mine.id, applicationId)).resolves.toEqual({
			ok: false,
			message: 'That member no longer exists.',
			emailSent: false,
		});
		expect(sendEmail).not.toHaveBeenCalled();
	});

	test('refuses an application that is no longer a member', async () => {
		const { id } = await insertPartner({ grant: 1 });
		const application = await insertApplication({
			status: 'withdrawn',
			partnerId: id,
		});

		await expect(resendWelcome(id, application.id)).resolves.toEqual({
			ok: false,
			message: 'Only a member can be sent another welcome, not withdrawn.',
			emailSent: false,
		});
		expect(sendEmail).not.toHaveBeenCalled();
	});

	test('a malformed or unknown id is a soft failure', async () => {
		const { id } = await insertPartner({ grant: 1 });
		const gone = {
			ok: false,
			message: 'That member no longer exists.',
			emailSent: false,
		};

		await expect(resendWelcome(id, 'not-an-id')).resolves.toEqual(gone);
		await expect(
			resendWelcome(id, '0199404c-2c5e-7000-8000-000000000000'),
		).resolves.toEqual(gone);
	});
});
