import { recordEvent } from '@/lib/history/eventLog';
import {
	insertApplication,
	insertPartner,
	partnerLedgerRow,
} from '@/test/db/fixtures';

import { ADMIN, PARTNER_MANAGER, daysAgo } from './shared';

/**
 * Two Partners: one live with a grant, an adjustment and two redemptions (a
 * new Member and a promoted application), one disabled.
 */
export const PARTNER_APPLICATION_COUNT = 2;

export async function seedPartners() {
	const live = await insertPartner({
		name: 'STSD',
		program: 'OSWeave',
		code: 'seed-partner-stsd',
		createdByUserId: PARTNER_MANAGER.id,
		grant: 10,
	});
	await partnerLedgerRow({
		partnerId: live.id,
		delta: 5,
		reason: 'adjust',
		actorUserId: PARTNER_MANAGER.id,
		body: 'Second cohort',
	});

	const joined = await insertApplication({
		name: 'Nia Brooks',
		email: 'nia@example.com',
		status: 'member',
		source: 'partner_invite',
		partnerId: live.id,
		waitlistedAt: null,
		approvedAt: daysAgo(3),
		submittedAt: daysAgo(3),
	});
	await recordEvent(
		{ kind: 'application', id: joined.id },
		{
			type: 'partner_joined',
			toStatus: 'member',
			body: 'Joined through the STSD Partner Link',
			createdAt: daysAgo(3),
		},
	);
	await partnerLedgerRow({
		partnerId: live.id,
		delta: -1,
		reason: 'redeem',
		applicationId: joined.id,
		createdAt: daysAgo(3),
	});

	const promoted = await insertApplication({
		name: 'Kofi Mensah',
		email: 'kofi@example.com',
		status: 'member',
		source: 'waitlist_signup',
		partnerId: live.id,
		approvedAt: daysAgo(1),
		submittedAt: daysAgo(9),
	});
	await recordEvent(
		{ kind: 'application', id: promoted.id },
		{
			type: 'partner_promoted',
			fromStatus: 'waitlisted',
			toStatus: 'member',
			body: 'Promoted through the STSD Partner Link',
			createdAt: daysAgo(1),
		},
	);
	await partnerLedgerRow({
		partnerId: live.id,
		delta: -1,
		reason: 'redeem',
		applicationId: promoted.id,
		createdAt: daysAgo(1),
	});

	await insertPartner({
		name: 'Open Roots',
		program: 'OSWeave',
		code: 'seed-partner-open-roots',
		createdByUserId: ADMIN.id,
		disabledAt: daysAgo(2),
		grant: 3,
	});
}
