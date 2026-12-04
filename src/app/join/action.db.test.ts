import { describe, expect, test, vi } from 'vitest';

import { db, membershipApplication } from '@/db';
import { fieldErrors, formDataWith } from '@/test/forms';
import { notifySlack } from '@/test/mocks/spies';
import { redirectTo } from '@/test/next';
import { buttonLinks, notes, richTextFields } from '@/test/slack';
import type { SlackMessage } from '@/lib/slack/blocks';
import * as applications from '@/lib/waitlist/applications';
import {
	applicationEvents,
	insertApplication,
	insertInvite,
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
	interaction: '12,2,0,0',
};

async function submit(fields: Record<string, string>) {
	await expect(
		submitMembershipApplication(null, formDataWith(fields)),
	).rejects.toMatchObject(redirectTo('/join/thank-you'));
	const [row] = await db().select().from(membershipApplication);
	return row;
}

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
