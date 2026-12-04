'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { isId } from '@/db/ids';
import { actorId, requirePermission } from '@/lib/access/adminAccess';
import {
	emailFailed,
	type ActionResult,
	type EmailActionResult,
} from '@/lib/admin/actionResult';
import {
	adjustQuota,
	createPartner as createPartnerFor,
	rotateCode,
	setDisabled,
} from '@/lib/partners/partners';
import { getApplication } from '@/lib/waitlist/applications';
import { resendPartnerWelcome } from '@/lib/waitlist/lifecycle';

const GONE = 'That partner no longer exists.';

function revalidate(partnerId?: string) {
	revalidatePath('/admin/partners');
	revalidatePath('/admin');
	if (partnerId) revalidatePath(`/admin/partners/${partnerId}`);
}

const createSchema = z.object({
	name: z.string().trim().min(1, 'Give the partner a name.').max(200),
	initialGrant: z
		.number('Give a whole number of members.')
		.int('Give a whole number of members.')
		.min(1, 'The opening grant has to be at least one member.')
		.max(10_000, 'That is more members than any partner needs.'),
});

export async function createPartner(
	name: string,
	initialGrant: number,
): Promise<ActionResult> {
	const session = await requirePermission('partners', 'manage');

	const parsed = createSchema.safeParse({ name, initialGrant });
	if (!parsed.success) {
		return {
			ok: false,
			message: parsed.error.issues[0]?.message ?? 'Please check the form.',
		};
	}

	const created = await createPartnerFor({
		...parsed.data,
		actorUserId: await actorId(session.user.id),
	});
	if (!created.ok) {
		return { ok: false, message: 'Please check the form.' };
	}

	revalidate();
	return { ok: true, message: `${created.partner.name} added.` };
}

const reasonSchema = z
	.string()
	.trim()
	.max(500, 'Keep the reason under 500 characters.')
	.optional();

/** The old link stops working at once, so the page asks first. */
export async function rotatePartnerLink(
	partnerId: string,
	reason?: string,
): Promise<ActionResult> {
	const session = await requirePermission('partners', 'manage');

	if (!isId(partnerId)) return { ok: false, message: GONE };

	const parsed = reasonSchema.safeParse(reason);
	if (!parsed.success) {
		return {
			ok: false,
			message: parsed.error.issues[0]?.message ?? 'Please check the form.',
		};
	}

	const rotated = await rotateCode(
		partnerId,
		await actorId(session.user.id),
		parsed.data,
	);
	if (!rotated.ok) return { ok: false, message: GONE };

	revalidate(partnerId);
	return {
		ok: true,
		message: 'New link ready. The old one no longer works.',
	};
}

export async function setPartnerDisabled(
	partnerId: string,
	disabled: boolean,
	reason?: string,
): Promise<ActionResult> {
	const session = await requirePermission('partners', 'manage');

	if (!isId(partnerId)) return { ok: false, message: GONE };

	const parsed = reasonSchema.safeParse(reason);
	if (!parsed.success) {
		return {
			ok: false,
			message: parsed.error.issues[0]?.message ?? 'Please check the form.',
		};
	}

	const result = await setDisabled(
		partnerId,
		disabled,
		await actorId(session.user.id),
		parsed.data,
	);
	if (!result.ok) return { ok: false, message: GONE };

	revalidate(partnerId);
	return {
		ok: true,
		message: disabled ? 'Link disabled.' : 'Link enabled.',
	};
}

/** A ledger row, never an edit; the reason is the audit trail. */
export async function adjustPartnerQuota(
	partnerId: string,
	delta: number,
	reason: string,
): Promise<ActionResult> {
	const session = await requirePermission('partners', 'manage');

	if (!isId(partnerId)) return { ok: false, message: GONE };

	const result = await adjustQuota(
		partnerId,
		delta,
		reason,
		await actorId(session.user.id),
	);
	if (!result.ok) {
		switch (result.reason) {
			case 'invalid_delta':
				return {
					ok: false,
					message: 'Give a whole number of members, not zero.',
				};
			case 'reason_required':
				return {
					ok: false,
					message: 'Say why — the ledger is the audit trail.',
				};
			case 'below_zero':
				return {
					ok: false,
					message: 'That would take the remaining quota below zero.',
				};
			case 'not_found':
				return { ok: false, message: GONE };
		}
	}

	revalidate(partnerId);
	return {
		ok: true,
		message: `${delta > 0 ? 'Added' : 'Removed'} ${Math.abs(delta)}. ${result.balance} remaining.`,
	};
}

/**
 * Send a Partner Member another welcome. The application has to be one of
 * this Partner's, so a row id from another page cannot be re-sent from here.
 */
export async function resendWelcome(
	partnerId: string,
	applicationId: string,
): Promise<EmailActionResult> {
	const session = await requirePermission('partners', 'manage');

	const missing = {
		ok: false,
		message: 'That member no longer exists.',
		emailSent: false,
	} as const;
	if (!isId(partnerId) || !isId(applicationId)) return missing;

	const application = await getApplication(applicationId);
	if (!application || application.partnerId !== partnerId) return missing;

	const outcome = await resendPartnerWelcome(applicationId, {
		userId: await actorId(session.user.id),
		email: session.user.email,
	});

	switch (outcome.kind) {
		case 'not-found':
			return missing;
		case 'wrong-status':
			return {
				ok: false,
				message: `Only a member can be sent another welcome, not ${outcome.status}.`,
				emailSent: false,
			};
		case 'email-failed':
			return emailFailed(outcome.outbound);
		case 'done':
			revalidatePath(`/admin/partners/${partnerId}`);
			return {
				ok: true,
				message: outcome.warning
					? `Welcome re-sent to ${application.email}. ${outcome.warning}`
					: `Welcome re-sent to ${application.email}.`,
			};
	}
}
