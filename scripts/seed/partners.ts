import { recordEvent } from '@/lib/history/eventLog';
import { partnerSubject } from '@/lib/partners/partners';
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
		code: 'seed-partner-stsd',
		createdByUserId: PARTNER_MANAGER.id,
		grant: 10,
	});
	await recordEvent(partnerSubject(live.id), {
		type: 'created',
		actorUserId: PARTNER_MANAGER.id,
		createdAt: daysAgo(10),
	});
	await recordEvent(partnerSubject(live.id), {
		type: 'link_rotated',
		actorUserId: PARTNER_MANAGER.id,
		body: 'Link was posted in a public channel',
		createdAt: daysAgo(5),
	});
	await recordEvent(partnerSubject(live.id), {
		type: 'link_disabled',
		actorUserId: PARTNER_MANAGER.id,
		body: 'Paused while the cohort was confirmed',
		createdAt: daysAgo(7),
	});
	await recordEvent(partnerSubject(live.id), {
		type: 'link_enabled',
		actorUserId: PARTNER_MANAGER.id,
		createdAt: daysAgo(6),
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

	const closed = await insertPartner({
		name: 'Open Roots',
		code: 'seed-partner-open-roots',
		createdByUserId: ADMIN.id,
		disabledAt: daysAgo(2),
		grant: 3,
	});
	await recordEvent(partnerSubject(closed.id), {
		type: 'created',
		actorUserId: ADMIN.id,
		createdAt: daysAgo(8),
	});
	await recordEvent(partnerSubject(closed.id), {
		type: 'link_disabled',
		actorUserId: ADMIN.id,
		body: 'Cohort finished',
		createdAt: daysAgo(2),
	});
}
