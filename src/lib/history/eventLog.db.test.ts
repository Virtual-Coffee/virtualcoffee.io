import { eq, isNull } from 'drizzle-orm';
import { describe, expect, test, vi } from 'vitest';

import {
	applicationEvent,
	cocReport,
	db,
	membershipApplication,
	submissionEvent,
	volunteerSignup,
} from '@/db';
import { newId } from '@/db/ids';
import type { Outbound } from '@/lib/outbound';
import {
	applicationEvents,
	applicationRow,
	failInserts,
	insertApplication,
	insertPartner,
	insertUser,
	insertVolunteer,
	volunteerEvents,
} from '@/test/db/fixtures';

import {
	history,
	neverAnnouncedAmong,
	neverAnnouncedCount,
	notifyAndRecord,
	recentEvents,
	recordEvent,
	recordImport,
	recordOutcome,
	transitionAndRecord,
	type AnnouncedScope,
	type StatusSubject,
	type SubmissionSubject,
	type VolunteerSubject,
} from './eventLog';

const SENT: Outbound = { ok: true, message: 'Sent.' };
const CAPTURED: Outbound = {
	ok: true,
	message: 'Captured, not delivered (test).',
	warning: 'Captured, not delivered (test).',
};
const FAILED: Outbound = {
	ok: false,
	definitelyNotSent: true,
	message: 'The server said no.',
};

async function insertCocReport() {
	const [row] = await db()
		.insert(cocReport)
		.values({
			reporteeName: 'Someone',
			timeLocation: 'Tuesday Coffee',
			description: 'A report.',
		})
		.returning({ id: cocReport.id });
	return {
		kind: 'submission',
		id: row.id,
		table: cocReport,
		eventKey: 'cocReportId',
	} as const satisfies SubmissionSubject;
}

async function insertVolunteerSignup() {
	const [row] = await db()
		.insert(volunteerSignup)
		.values({ name: 'Ada', email: 'ada@example.test' })
		.returning({ id: volunteerSignup.id });
	return {
		kind: 'submission',
		id: row.id,
		table: volunteerSignup,
		eventKey: 'volunteerSignupId',
	} as const satisfies SubmissionSubject;
}

async function submissionEvents(subject: SubmissionSubject) {
	return db()
		.select({
			type: submissionEvent.type,
			body: submissionEvent.body,
			actorUserId: submissionEvent.actorUserId,
			fromStatus: submissionEvent.fromStatus,
			toStatus: submissionEvent.toStatus,
			cocReportId: submissionEvent.cocReportId,
		})
		.from(submissionEvent)
		.where(eq(submissionEvent[subject.eventKey], subject.id))
		.orderBy(submissionEvent.createdAt);
}

describe('recordEvent', () => {
	test('writes an application event', async () => {
		const { id } = await insertApplication({});
		const actor = await insertUser({});

		await recordEvent(
			{ kind: 'application', id },
			{ type: 'note', body: 'Hello', actorUserId: actor.id },
		);

		expect(await applicationEvents(id)).toEqual([
			{ type: 'note', body: 'Hello', actorUserId: actor.id },
		]);
	});

	test('writes a submission event against the kind’s own column', async () => {
		const subject = await insertCocReport();
		const backdated = new Date('2024-01-02T03:04:05Z');

		await recordEvent(subject, {
			type: 'imported',
			body: 'Imported',
			createdAt: backdated,
		});

		const [row] = await db()
			.select({
				cocReportId: submissionEvent.cocReportId,
				volunteerSignupId: submissionEvent.volunteerSignupId,
				createdAt: submissionEvent.createdAt,
			})
			.from(submissionEvent);
		expect(row).toEqual({
			cocReportId: subject.id,
			volunteerSignupId: null,
			createdAt: backdated,
		});
	});
});

describe('recordImport', () => {
	test('backdates the row, names the record and takes the classified status', async () => {
		const { id } = await insertApplication({});
		const submittedAt = new Date('2021-05-06T07:08:09Z');

		await recordImport(
			{ kind: 'application', id },
			'recABC123',
			submittedAt,
			'waitlisted',
		);

		const [row] = await db()
			.select({
				type: applicationEvent.type,
				body: applicationEvent.body,
				toStatus: applicationEvent.toStatus,
				createdAt: applicationEvent.createdAt,
			})
			.from(applicationEvent)
			.where(eq(applicationEvent.applicationId, id));
		expect(row).toEqual({
			type: 'imported',
			body: 'Imported from Airtable (recABC123)',
			toStatus: 'waitlisted',
			createdAt: submittedAt,
		});
	});

	test('a Submission is imported at whatever status it already had', async () => {
		const subject = await insertCocReport();

		await recordImport(subject, 'recXYZ789', new Date('2020-01-01T00:00:00Z'));

		expect(await submissionEvents(subject)).toMatchObject([
			{
				type: 'imported',
				body: 'Imported from Airtable (recXYZ789)',
				fromStatus: null,
				toStatus: null,
			},
		]);
	});

	test('joins a transaction the caller passes, so a rollback takes it with it', async () => {
		const { id } = await insertApplication({});

		await expect(
			db().transaction(async (tx) => {
				await recordImport(
					{ kind: 'application', id },
					'recROLLBACK',
					new Date(),
					'waitlisted',
					tx,
				);
				throw new Error('the import failed after the event');
			}),
		).rejects.toThrow('the import failed after the event');

		expect(await applicationEvents(id)).toEqual([]);
	});
});

async function insertVolunteerRow() {
	const { id } = await insertVolunteer({ slackUserId: 'U_HISTORY' });
	return { kind: 'volunteer', id } as const satisfies VolunteerSubject;
}

describe('recordOutcome', () => {
	test('an email that went is email_sent, one that did not is email_failed', async () => {
		const { id } = await insertApplication({});
		const subject = { kind: 'application', id } as const;

		await recordOutcome(subject, {
			channel: 'email',
			outbound: SENT,
			what: 'Coffee invite to a@example.test',
		});
		await recordOutcome(subject, {
			channel: 'email',
			outbound: FAILED,
			what: 'Coffee invite to a@example.test',
		});

		expect(await applicationEvents(id)).toEqual([
			{
				type: 'email_sent',
				body: 'Coffee invite to a@example.test',
				actorUserId: null,
			},
			{
				type: 'email_failed',
				body: 'Coffee invite to a@example.test failed: The server said no.',
				actorUserId: null,
			},
		]);
	});

	test('a Captured send is still sent, and the body says how', async () => {
		const { id } = await insertApplication({});

		await recordOutcome(
			{ kind: 'application', id },
			{ channel: 'slack', outbound: CAPTURED, what: 'Slack notified' },
		);

		expect(await applicationEvents(id)).toEqual([
			{
				type: 'notification_sent',
				body: 'Slack notified — Captured, not delivered (test).',
				actorUserId: null,
			},
		]);
	});

	test('a Submission’s outcomes are notifications on either channel', async () => {
		const subject = await insertCocReport();

		await recordOutcome(subject, {
			channel: 'slack',
			outbound: SENT,
			what: 'Slack notified of a CoC report',
		});
		await recordOutcome(subject, {
			channel: 'github issue',
			outbound: FAILED,
			what: 'GitHub issue',
		});
		// Nothing emails about a Submission; the type says so, so this never runs.
		const notEmail = () =>
			// @ts-expect-error email is not a Submission channel
			recordOutcome(subject, { channel: 'email', outbound: SENT, what: '' });
		expect(notEmail).toBeTypeOf('function');

		expect(await submissionEvents(subject)).toMatchObject([
			{ type: 'notification_sent', body: 'Slack notified of a CoC report' },
			{
				type: 'notification_failed',
				body: 'GitHub issue failed: The server said no.',
			},
		]);
	});

	test('a Volunteer is emailed and DMed, and both outcomes are theirs', async () => {
		const subject = await insertVolunteerRow();
		const actor = await insertUser({ name: 'Grace' });

		await recordOutcome(subject, {
			channel: 'email',
			outbound: SENT,
			what: 'Volunteer welcome to v@example.test',
			actorUserId: actor.id,
		});
		await recordOutcome(subject, {
			channel: 'slack',
			outbound: FAILED,
			what: 'Volunteer DM',
		});

		expect(await volunteerEvents(subject.id)).toEqual([
			{
				type: 'email_sent',
				body: 'Volunteer welcome to v@example.test',
				actorUserId: actor.id,
			},
			{
				type: 'notification_failed',
				body: 'Volunteer DM failed: The server said no.',
				actorUserId: null,
			},
		]);
	});

	test('a Partner records link events and reads them back with the actor', async () => {
		const { id } = await insertPartner();
		const actor = await insertUser({ name: 'Grace' });
		const subject = { kind: 'partner', id } as const;

		await recordEvent(subject, {
			type: 'link_disabled',
			actorUserId: actor.id,
			body: 'Leaked',
		});

		expect(await history(subject)).toEqual([
			expect.objectContaining({
				type: 'link_disabled',
				body: 'Leaked',
				actorName: 'Grace',
				fromStatus: null,
				toStatus: null,
			}),
		]);
	});

	test('a lost audit line is logged and reported, never thrown', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const failing = await failInserts('application_event');
		try {
			const { id } = await insertApplication({});

			await expect(
				recordOutcome(
					{ kind: 'application', id },
					{ channel: 'email', outbound: SENT, what: 'Coffee invite' },
				),
			).resolves.toBe(false);

			expect(error).toHaveBeenCalledOnce();
			expect(await applicationEvents(id)).toEqual([]);
		} finally {
			await failing.remove();
			error.mockRestore();
		}
	});
});

describe('notifyAndRecord', () => {
	test('records what the sender returned', async () => {
		const { id } = await insertApplication({});

		await notifyAndRecord(
			{ kind: 'application', id },
			{ channel: 'slack', what: 'Slack notified' },
			async () => SENT,
		);

		expect(await applicationEvents(id)).toEqual([
			{ type: 'notification_sent', body: 'Slack notified', actorUserId: null },
		]);
	});

	test('a sender that throws is recorded as a failure, never thrown', async () => {
		const { id } = await insertApplication({});

		await notifyAndRecord(
			{ kind: 'application', id },
			{ channel: 'slack', what: 'Slack notified' },
			async () => {
				throw new Error('socket hang up');
			},
		);

		expect(await applicationEvents(id)).toEqual([
			{
				type: 'notification_failed',
				body: 'Slack notified failed: socket hang up',
				actorUserId: null,
			},
		]);
	});
});

describe('transitionAndRecord', () => {
	test('moves the row and records it together', async () => {
		const { id } = await insertApplication({ status: 'waitlisted' });
		const actor = await insertUser({});

		const moved = await transitionAndRecord(
			{ kind: 'application', id },
			'waitlisted',
			{ status: 'coffee_invited' },
			{ type: 'coffee_invited', actorUserId: actor.id },
		);

		expect(moved).toBe(true);
		expect((await applicationRow(id)).status).toBe('coffee_invited');
		expect(await applicationEvents(id)).toEqual([
			{ type: 'coffee_invited', body: null, actorUserId: actor.id },
		]);
		expect(await history({ kind: 'application', id })).toMatchObject([
			{ fromStatus: 'waitlisted', toStatus: 'coffee_invited' },
		]);
	});

	test('a stale `from` writes nothing', async () => {
		const { id } = await insertApplication({ status: 'coffee_invited' });

		const moved = await transitionAndRecord(
			{ kind: 'application', id },
			'waitlisted',
			{ status: 'declined' },
			{ type: 'declined' },
		);

		expect(moved).toBe(false);
		expect((await applicationRow(id)).status).toBe('coffee_invited');
		expect(await applicationEvents(id)).toEqual([]);
	});

	test('`guard` fences a write that leaves the status alone', async () => {
		const { id } = await insertApplication({ status: 'coffee_invited' });
		const subject = { kind: 'application', id } as const;
		const record = () =>
			transitionAndRecord(
				subject,
				'coffee_invited',
				{ coffeeAttendedAt: new Date() },
				{ type: 'attendance_recorded' },
				isNull(membershipApplication.coffeeAttendedAt),
			);

		expect(await record()).toBe(true);
		expect(await record()).toBe(false);
		expect(await history(subject)).toMatchObject([
			{ type: 'attendance_recorded', fromStatus: null, toStatus: null },
		]);
	});

	test('a failed event insert rolls the status change back', async () => {
		const { id } = await insertApplication({ status: 'waitlisted' });
		const failing = await failInserts('application_event');
		try {
			await expect(
				transitionAndRecord(
					{ kind: 'application', id },
					'waitlisted',
					{ status: 'declined' },
					{ type: 'declined' },
				),
			).rejects.toThrow();
			expect((await applicationRow(id)).status).toBe('waitlisted');
		} finally {
			await failing.remove();
		}
	});

	test('fences a Submission on its own table', async () => {
		const subject = await insertCocReport();

		const moved = await transitionAndRecord(
			subject,
			'new',
			{ status: 'in_progress' },
			{ type: 'status_changed' },
		);
		const again = await transitionAndRecord(
			subject,
			'new',
			{ status: 'resolved' },
			{ type: 'status_changed' },
		);

		expect([moved, again]).toEqual([true, false]);
		const [row] = await db()
			.select({ status: cocReport.status })
			.from(cocReport)
			.where(eq(cocReport.id, subject.id));
		expect(row.status).toBe('in_progress');
		expect(await submissionEvents(subject)).toMatchObject([
			{ type: 'status_changed', fromStatus: 'new', toStatus: 'in_progress' },
		]);
	});

	test('an unknown id moves nothing', async () => {
		expect(
			await transitionAndRecord(
				{ kind: 'application', id: newId() },
				'waitlisted',
				{ status: 'declined' },
				{ type: 'declined' },
			),
		).toBe(false);
	});
});

describe('history', () => {
	test('newest first, ties broken by the id, with the actor joined', async () => {
		const { id } = await insertApplication({});
		const other = await insertApplication({});
		const actor = await insertUser({ name: 'Grace' });
		const subject = { kind: 'application', id } as const;
		const earlier = new Date('2024-03-01T00:00:00Z');
		const tie = new Date('2024-03-02T00:00:00Z');

		await recordEvent(subject, {
			type: 'note',
			body: 'earliest',
			createdAt: earlier,
		});
		await recordEvent(subject, {
			type: 'note',
			body: 'tie, written first',
			createdAt: tie,
			actorUserId: actor.id,
		});
		await recordEvent(subject, {
			type: 'note',
			body: 'tie, written second',
			createdAt: tie,
		});
		await recordEvent(
			{ kind: 'application', id: other.id },
			{ type: 'note', body: 'another application' },
		);

		expect(await history(subject)).toMatchObject([
			{
				type: 'note',
				body: 'tie, written second',
				actorName: null,
				createdAt: tie,
			},
			{ body: 'tie, written first', actorName: 'Grace', createdAt: tie },
			{ body: 'earliest', actorName: null, createdAt: earlier },
		]);
	});

	test('carries the statuses a transition recorded', async () => {
		const { id } = await insertApplication({ status: 'waitlisted' });
		const subject = { kind: 'application', id } as const;

		await transitionAndRecord(
			subject,
			'waitlisted',
			{ status: 'coffee_invited' },
			{ type: 'coffee_invited' },
		);

		expect(await history(subject)).toMatchObject([
			{ fromStatus: 'waitlisted', toStatus: 'coffee_invited' },
		]);
	});

	test('a Volunteer’s rows come back newest first, with no statuses', async () => {
		const subject = await insertVolunteerRow();
		const other = await insertVolunteer({ slackUserId: 'U_OTHER' });

		await recordEvent(subject, {
			type: 'email_sent',
			body: 'first',
			createdAt: new Date('2024-03-01T00:00:00Z'),
		});
		await recordEvent(subject, {
			type: 'email_failed',
			body: 'second',
			createdAt: new Date('2024-03-02T00:00:00Z'),
		});
		await recordEvent(
			{ kind: 'volunteer', id: other.id },
			{ type: 'email_sent', body: 'another volunteer' },
		);

		expect(await history(subject)).toMatchObject([
			{
				type: 'email_failed',
				body: 'second',
				fromStatus: null,
				toStatus: null,
			},
			{ type: 'email_sent', body: 'first', fromStatus: null, toStatus: null },
		]);
	});

	test('a Submission reads only the rows on its own key', async () => {
		const report = await insertCocReport();
		const signup = await insertVolunteerSignup();

		await recordEvent(report, { type: 'note', body: 'about the report' });
		await recordEvent(signup, { type: 'note', body: 'about the signup' });

		expect((await history(report)).map((row) => row.body)).toEqual([
			'about the report',
		]);
		expect((await history(signup)).map((row) => row.body)).toEqual([
			'about the signup',
		]);
	});
});

describe('recentEvents', () => {
	const at = (day: number) => new Date(`2024-04-0${day}T00:00:00Z`);

	test('merges both tables newest first and stops at the limit', async () => {
		const application = await insertApplication({});
		const report = await insertCocReport();

		await recordEvent(
			{ kind: 'application', id: application.id },
			{ type: 'note', body: 'oldest', createdAt: at(1) },
		);
		await recordEvent(report, {
			type: 'note',
			body: 'middle',
			createdAt: at(2),
		});
		await recordEvent(
			{ kind: 'application', id: application.id },
			{ type: 'note', body: 'newest', createdAt: at(3) },
		);

		const rows = await recentEvents({
			applications: true,
			submissions: [{ eventKey: 'cocReportId' }],
			limit: 2,
		});

		expect(rows.map((row) => [row.kind, row.body])).toEqual([
			['application', 'newest'],
			['submission', 'middle'],
		]);
	});

	test('a tie across the two tables falls to the newer id, not the table read first', async () => {
		const application = await insertApplication({});
		const report = await insertCocReport();

		// Applications are read first; the submission event is the newer row.
		await recordEvent(
			{ kind: 'application', id: application.id },
			{ type: 'note', body: 'written first', createdAt: at(1) },
		);
		await recordEvent(report, {
			type: 'note',
			body: 'written second',
			createdAt: at(1),
		});

		const rows = await recentEvents({
			applications: true,
			submissions: [{ eventKey: 'cocReportId' }],
			limit: 15,
		});

		expect(rows.map((row) => [row.kind, row.body])).toEqual([
			['submission', 'written second'],
			['application', 'written first'],
		]);
	});

	test('carries the reference, and the name where the subject has one', async () => {
		const application = await insertApplication({ name: 'Ada Lovelace' });
		const report = await insertCocReport();

		await recordEvent(
			{ kind: 'application', id: application.id },
			{ type: 'note' },
		);
		await recordEvent(report, { type: 'note' });

		const rows = await recentEvents({
			applications: true,
			submissions: [{ eventKey: 'cocReportId' }],
			limit: 15,
		});
		const [reportRow] = await db()
			.select({ reference: cocReport.reference })
			.from(cocReport)
			.where(eq(cocReport.id, report.id));

		expect(rows.find((row) => row.kind === 'application')).toMatchObject({
			subjectId: application.id,
			eventKey: null,
			name: 'Ada Lovelace',
			reference: (await applicationRow(application.id)).reference,
		});
		expect(rows.find((row) => row.kind === 'submission')).toMatchObject({
			subjectId: report.id,
			eventKey: 'cocReportId',
			name: null,
			reference: reportRow.reference,
		});
	});

	test('omits a table, and a Submission kind, the caller did not ask for', async () => {
		const application = await insertApplication({});
		const report = await insertCocReport();
		const signup = await insertVolunteerSignup();

		await recordEvent(
			{ kind: 'application', id: application.id },
			{ type: 'note', body: 'application' },
		);
		await recordEvent(report, { type: 'note', body: 'coc' });
		await recordEvent(signup, { type: 'note', body: 'volunteers' });

		const rows = await recentEvents({
			applications: false,
			submissions: [{ eventKey: 'cocReportId' }],
			limit: 15,
		});

		expect(rows.map((row) => row.body)).toEqual(['coc']);
	});

	test('asked for nothing, it reads nothing', async () => {
		const application = await insertApplication({});
		await recordEvent(
			{ kind: 'application', id: application.id },
			{ type: 'note', body: 'application' },
		);

		expect(
			await recentEvents({ applications: false, submissions: [], limit: 15 }),
		).toEqual([]);
	});
});

describe('never announced', () => {
	type Step = 'failed' | 'sent' | 'imported';

	const APPLICATION: AnnouncedScope = { kind: 'application' };
	const SUBMISSION: AnnouncedScope = {
		kind: 'submission',
		table: cocReport,
		eventKey: 'cocReportId',
	};
	const MOVED_ON = {
		application: 'coffee_invited',
		submission: 'in_progress',
	} as const;

	const cases: {
		name: string;
		steps: Step[];
		movedOn?: true;
		flagged: boolean;
	}[] = [
		{ name: 'failed', steps: ['failed'], flagged: true },
		{ name: 'failed then sent', steps: ['failed', 'sent'], flagged: true },
		{ name: 'sent', steps: ['sent'], flagged: false },
		{ name: 'no events', steps: [], flagged: true },
		{ name: 'imported', steps: ['imported'], flagged: false },
		{
			name: 'imported then failed',
			steps: ['imported', 'failed'],
			flagged: true,
		},
		{
			name: 'failed, status moved on',
			steps: ['failed'],
			movedOn: true,
			flagged: false,
		},
	];

	async function seed(scope: AnnouncedScope, steps: Step[], movedOn?: true) {
		const subject: StatusSubject =
			scope.kind === 'application'
				? { kind: 'application', id: (await insertApplication({})).id }
				: await insertCocReport();

		// Spaced out: History orders by `created_at`, then by id.
		for (const [i, step] of steps.entries()) {
			const createdAt = new Date(Date.now() + i * 1000);
			if (step === 'imported') await recordImport(subject, 'recX', createdAt);
			else
				await recordEvent(subject, {
					type: step === 'failed' ? 'notification_failed' : 'notification_sent',
					createdAt,
				});
		}

		if (movedOn && subject.kind === 'application') {
			await db()
				.update(membershipApplication)
				.set({ status: MOVED_ON.application })
				.where(eq(membershipApplication.id, subject.id));
		} else if (movedOn) {
			await db()
				.update(cocReport)
				.set({ status: MOVED_ON.submission })
				.where(eq(cocReport.id, subject.id));
		}

		return subject.id;
	}

	describe.each([
		['Application', APPLICATION],
		['Submission', SUBMISSION],
	])('%s', (_, scope) => {
		test.each(cases)('$name', async ({ steps, movedOn, flagged }) => {
			const before = await neverAnnouncedCount(scope);
			const id = await seed(scope, steps, movedOn);

			await expect(neverAnnouncedAmong(scope, [id])).resolves.toEqual(
				flagged ? [id] : [],
			);
			await expect(neverAnnouncedCount(scope)).resolves.toBe(
				before + (flagged ? 1 : 0),
			);
		});
	});
});
