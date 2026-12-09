import { describe, expect, test, vi } from 'vitest';

import { db, membershipApplication } from '@/db';
import { fieldErrors, formDataWith } from '@/test/forms';
import { partnerWelcome } from '@/emails/partnerWelcome';
import { partnerBalance } from '@/lib/partners/partners';
import { notifySlack, sendEmail } from '@/test/mocks/spies';
import { NOT_SENT, SENT } from '@/test/outbound';
import { redirectTo } from '@/test/next';
import { buttonLinks, notes, richTextFields } from '@/test/slack';
import type { SlackMessage } from '@/lib/slack/blocks';
import * as applications from '@/lib/waitlist/applications';
import {
	applicationEvents,
	insertApplication,
	insertInvite,
	insertPartner,
	inviteRow,
} from '@/test/db/fixtures';

import { submitMembershipApplication } from './action';

/** The message the last Slack post carried. */
function posted(): SlackMessage {
	const call = notifySlack.mock.lastCall;
	if (!call) throw new Error('notifySlack was not called');
	return call[1] as SlackMessage;
}

const valid = {
	name: 'Ada Lovelace',
	email: 'ada@example.test',
	agree: 'agree',
	interaction: '12,2,0',
};

async function submit(fields: Record<string, string>) {
	await expect(
		submitMembershipApplication(null, formDataWith(fields)),
	).rejects.toMatchObject(redirectTo('/join/thank-you'));
	const [row] = await db().select().from(membershipApplication);
	return row;
}

describe('submitMembershipApplication through a Partner Link', () => {
	const joinVia = (code: string, fields: Record<string, string> = valid) =>
		submitMembershipApplication(
			null,
			formDataWith({ ...fields, partner: code }),
		);

	test('makes a member, announces the Partner and lands on the thank-you page', async () => {
		notifySlack.mockResolvedValue({ ok: true, message: 'Posted to Slack.' });
		sendEmail.mockResolvedValue(SENT);
		const stsd = await insertPartner({ name: 'STSD', grant: 2 });

		await expect(joinVia(stsd.code)).rejects.toMatchObject(
			redirectTo('/join/partner/thank-you'),
		);

		const [row] = await db().select().from(membershipApplication);
		expect(row).toMatchObject({
			status: 'member',
			source: 'partner_invite',
			partnerId: stsd.id,
			howDidYouHear: null,
		});
		expect(sendEmail).toHaveBeenCalledWith(
			partnerWelcome,
			expect.objectContaining({ name: 'Ada Lovelace' }),
			{ to: 'ada@example.test' },
		);
		expect(posted().text).toBe('Partner Member Joined — STSD');
		expect(richTextFields(posted())).toEqual({
			Name: 'Ada Lovelace',
			Email: 'ada@example.test',
			Partner: 'STSD',
		});
		expect(buttonLinks(posted())).toEqual({
			'View in admin': expect.stringMatching(
				new RegExp(`/admin/waitlist/${row.id}$`),
			),
		});
		await expect(applicationEvents(row.id)).resolves.toEqual([
			expect.objectContaining({ type: 'partner_joined' }),
			expect.objectContaining({ type: 'email_sent' }),
			expect.objectContaining({
				type: 'notification_sent',
				body: 'Slack notified of a Partner member joining',
			}),
		]);
	});

	test('drops a posted howDidYouHear', async () => {
		notifySlack.mockResolvedValue({ ok: true, message: 'Posted to Slack.' });
		sendEmail.mockResolvedValue(SENT);
		const stsd = await insertPartner({ grant: 1 });

		await expect(
			joinVia(stsd.code, { ...valid, howDidYouHear: 'A friend' }),
		).rejects.toMatchObject(redirectTo('/join/partner/thank-you'));

		const [row] = await db().select().from(membershipApplication);
		expect(row.howDidYouHear).toBeNull();
	});

	test('a spammy-looking name is not quarantined', async () => {
		notifySlack.mockResolvedValue({ ok: true, message: 'Posted to Slack.' });
		sendEmail.mockResolvedValue(SENT);
		const stsd = await insertPartner({ grant: 1 });

		await expect(
			joinVia(stsd.code, { ...valid, name: 'HXtBTQgRAfwqQQPyStQoKS' }),
		).rejects.toMatchObject(redirectTo('/join/partner/thank-you'));

		const [row] = await db().select().from(membershipApplication);
		expect(row.status).toBe('member');
	});

	test('a Slack outage is recorded, and the applicant is still welcomed', async () => {
		notifySlack.mockResolvedValue({
			ok: false,
			definitelyNotSent: false,
			message: 'Could not reach Slack: fetch failed',
		});
		sendEmail.mockResolvedValue(SENT);
		const stsd = await insertPartner({ grant: 1 });

		await expect(joinVia(stsd.code)).rejects.toMatchObject(
			redirectTo('/join/partner/thank-you'),
		);

		const [row] = await db().select().from(membershipApplication);
		await expect(applicationEvents(row.id)).resolves.toContainEqual(
			expect.objectContaining({ type: 'notification_failed' }),
		);
	});

	test('a failed welcome email lands on the variant page and the Slack post says so', async () => {
		notifySlack.mockResolvedValue({ ok: true, message: 'Posted to Slack.' });
		sendEmail.mockResolvedValue(NOT_SENT);
		const stsd = await insertPartner({ grant: 1 });

		await expect(joinVia(stsd.code)).rejects.toMatchObject(
			redirectTo('/join/partner/thank-you?emailed=0'),
		);

		expect(notes(posted())).toEqual([expect.stringContaining('did not send')]);
	});

	test('an existing member is told so and nothing is spent', async () => {
		const stsd = await insertPartner({ grant: 1 });
		await insertApplication({ email: 'ada@example.test', status: 'member' });

		await expect(joinVia(stsd.code)).resolves.toEqual(
			fieldErrors({ email: expect.stringContaining('already a member') }),
		);

		await expect(partnerBalance(stsd.id)).resolves.toBe(1);
		expect(notifySlack).not.toHaveBeenCalled();
		expect(sendEmail).not.toHaveBeenCalled();
	});

	test.each([
		['an unknown code', async () => 'nope'],
		[
			'a disabled link',
			async () =>
				(await insertPartner({ grant: 1, disabledAt: new Date() })).code,
		],
		['an exhausted link', async () => (await insertPartner({ grant: 0 })).code],
	])(
		'%s sends them back to the link, which says it is no longer active, and saves nothing',
		async (_name, makeCode) => {
			const code = await makeCode();

			await expect(joinVia(code)).rejects.toMatchObject(
				redirectTo(`/join?partner=${code}`),
			);

			expect(await db().select().from(membershipApplication)).toEqual([]);
			expect(notifySlack).not.toHaveBeenCalled();
			expect(sendEmail).not.toHaveBeenCalled();
		},
	);

	test('the Partner Link wins over a Claim Link in the same submission', async () => {
		notifySlack.mockResolvedValue({ ok: true, message: 'Posted to Slack.' });
		sendEmail.mockResolvedValue(SENT);
		const stsd = await insertPartner({ grant: 1 });
		const { id, token } = await insertInvite({ inviterSlackUserId: 'U_GRACE' });

		await expect(
			joinVia(stsd.code, { ...valid, invite: token }),
		).rejects.toMatchObject(redirectTo('/join/partner/thank-you'));

		const [row] = await db().select().from(membershipApplication);
		expect(row).toMatchObject({ source: 'partner_invite', inviteId: null });
		await expect(inviteRow(id)).resolves.toMatchObject({ status: 'pending' });
	});

	test('the same field checks apply, and the slot is untouched', async () => {
		const stsd = await insertPartner({ grant: 1 });

		await expect(
			joinVia(stsd.code, { name: '', email: 'x', agree: 'agree' }),
		).resolves.toMatchObject({ is_error: true });

		await expect(partnerBalance(stsd.id)).resolves.toBe(1);
	});
});

describe('submitMembershipApplication', () => {
	test('writes a waitlisted application and records the consent', async () => {
		notifySlack.mockResolvedValue({ ok: true, message: 'Posted to Slack.' });
		const row = await submit({
			...valid,
			githubUsername: 'https://github.com/AdaL/',
			pronouns: '  she/her ',
		});

		expect(row).toMatchObject({
			status: 'waitlisted',
			source: 'waitlist_signup',
			isPriority: false,
			githubUsername: 'AdaL',
			pronouns: 'she/her',
			inviteId: null,
			referrer: null,
		});
		expect(row.agreedToCocAt).toBeInstanceOf(Date);
		expect(row.waitlistedAt).toBeInstanceOf(Date);
		await expect(applicationEvents(row.id)).resolves.toEqual([
			{ type: 'submitted', body: 'Application submitted', actorUserId: null },
			expect.objectContaining({
				type: 'notification_sent',
				body: 'Slack notified of a new application',
			}),
		]);
		expect(notifySlack).toHaveBeenCalledWith(
			'membership',
			expect.objectContaining({
				text: 'Application Received — Membership waitlist',
			}),
		);
		expect(richTextFields(posted())).toEqual({
			Name: 'Ada Lovelace',
			Email: 'ada@example.test',
		});
		expect(buttonLinks(posted())).toEqual({
			'View in admin': expect.stringMatching(
				new RegExp(`/admin/waitlist/${row.id}$`),
			),
		});
		// The one application just written is the whole queue.
		expect(notes(posted())).toEqual([
			expect.stringMatching(
				/^\*1\* waiting on a first decision · <.*\/admin\/waitlist\|Waitlist queue>$/,
			),
		]);
	});

	test('a flagged submission is quarantined silently: no Slack post, no notification event', async () => {
		const row = await submit({
			...valid,
			name: 'HXtBTQgRAfwqQQPyStQoKS',
			email: 'flagged@example.test',
		});

		expect(row.status).toBe('suspected_spam');
		expect(notifySlack).not.toHaveBeenCalled();
		const events = await applicationEvents(row.id);
		expect(events.map((event) => event.type)).not.toContain(
			'notification_sent',
		);
		expect(events.map((event) => event.type)).not.toContain(
			'notification_failed',
		);
	});

	test.each([
		['absent', undefined],
		['all zero', '0,0,0,0'],
		['unparseable', 'garbage'],
	])(
		'a submission with %s interaction evidence is quarantined with no Slack post',
		async (_label, interaction) => {
			const { interaction: _typed, ...fields } = valid;
			const row = await submit(
				interaction ? { ...fields, interaction } : fields,
			);

			expect(row.status).toBe('suspected_spam');
			expect(notifySlack).not.toHaveBeenCalled();
			const events = await applicationEvents(row.id);
			expect(events).toContainEqual(
				expect.objectContaining({
					type: 'flagged_as_spam',
					body: 'No typing or pointer activity on the form',
				}),
			);
		},
	);

	test('a repeat from a quarantined email writes nothing more and looks like a signup', async () => {
		const fields = {
			...valid,
			name: 'HXtBTQgRAfwqQQPyStQoKS',
			email: 'flagged@example.test',
		};
		await submit(fields);
		const before = await db().select().from(membershipApplication);

		await expect(
			submitMembershipApplication(null, formDataWith(fields)),
		).rejects.toMatchObject(redirectTo('/join/thank-you'));

		await expect(db().select().from(membershipApplication)).resolves.toEqual(
			before,
		);
		expect(notifySlack).not.toHaveBeenCalled();
	});

	test('the footer counts quarantined submissions and links to their page', async () => {
		notifySlack.mockResolvedValue({ ok: true, message: 'Posted to Slack.' });
		await insertApplication({ status: 'suspected_spam' });

		await submit(valid);

		expect(notes(posted())).toEqual([
			expect.stringMatching(
				/^\*1\* waiting on a first decision · <.*\/admin\/waitlist\/suspected-spam\|1 suspected spam> · <.*\/admin\/waitlist\|Waitlist queue>$/,
			),
		]);
	});

	test('a queue count that cannot be read is logged and left off; the post still goes out', async () => {
		notifySlack.mockResolvedValue({ ok: true, message: 'Posted to Slack.' });
		const counts = vi
			.spyOn(applications, 'statusCounts')
			.mockRejectedValueOnce(new Error('connection reset'));
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});

		const row = await submit(valid);

		expect(notifySlack).toHaveBeenCalledOnce();
		expect(notes(posted())).toEqual([]);
		expect(error).toHaveBeenCalledWith(
			'Waitlist count unavailable for the Slack post',
			expect.any(Error),
		);
		await expect(applicationEvents(row.id)).resolves.toEqual([
			expect.objectContaining({ type: 'submitted' }),
			expect.objectContaining({ type: 'notification_sent' }),
		]);
		counts.mockRestore();
		error.mockRestore();
	});

	test('an email already in the pipeline is refused with the form copy', async () => {
		await insertApplication({ email: 'Ada@Example.test', status: 'member' });

		await expect(
			submitMembershipApplication(null, formDataWith(valid)),
		).resolves.toEqual(
			fieldErrors({ email: expect.stringContaining('already an application') }),
		);
		expect(notifySlack).not.toHaveBeenCalled();
	});

	test('an invited application is announced as such', async () => {
		notifySlack.mockResolvedValue({ ok: true, message: 'Posted to Slack.' });
		const { token } = await insertInvite({
			inviterSlackUserId: 'U_GRACE',
			inviterName: 'Grace Hopper',
		});

		const row = await submit({ ...valid, invite: token });

		expect(posted().text).toBe(
			'Invited Application Received — Invited by Grace Hopper',
		);
		expect(richTextFields(posted())).toMatchObject({
			'Invited by': 'Grace Hopper',
		});
		expect(buttonLinks(posted())).toEqual({
			'View in admin': expect.stringMatching(
				new RegExp(`/admin/waitlist/${row.id}$`),
			),
		});
		await expect(applicationEvents(row.id)).resolves.toEqual([
			expect.objectContaining({
				type: 'submitted',
				body: 'Application submitted from an invite by Grace Hopper',
			}),
			expect.objectContaining({ type: 'notification_sent' }),
		]);
	});

	test('an expired link is announced as an ordinary signup', async () => {
		notifySlack.mockResolvedValue({ ok: true, message: 'Posted to Slack.' });
		const { token } = await insertInvite({
			inviterSlackUserId: 'U_GRACE',
			expiresAt: new Date(Date.now() - 1000),
		});

		await submit({ ...valid, invite: token });

		expect(posted().text).toBe('Application Received — Membership waitlist');
		expect(richTextFields(posted())).not.toHaveProperty('Invited by');
	});

	/** ADR 0005: the application is saved before Slack is asked. */
	test('a Slack failure is recorded on the application, not shown to the applicant', async () => {
		// notifySlack() returns rather than throws, by contract.
		notifySlack.mockResolvedValue({
			ok: false,
			definitelyNotSent: false,
			message: 'Could not reach Slack: fetch failed',
		});
		const { token } = await insertInvite({ inviterSlackUserId: 'U_GRACE' });

		const row = await submit({ ...valid, invite: token });

		expect(row.isPriority).toBe(true);
		await expect(applicationEvents(row.id)).resolves.toEqual([
			expect.objectContaining({ type: 'submitted' }),
			expect.objectContaining({
				type: 'notification_failed',
				body: expect.stringContaining('fetch failed'),
			}),
		]);
	});
});
