import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

import {
	db,
	membershipApplication,
	partner,
	type ApplicationStatus,
	type Database,
	type MembershipApplication,
	type Partner,
	type Transaction,
} from '@/db';
import { checkNote } from '@/lib/admin/notes';
import { sendEmail } from '@/lib/email/transport';
import type { EmailTemplate } from '@/lib/email/render';
import { coffeeInvite } from '@/emails/coffeeInvite';
import { partnerWelcome } from '@/emails/partnerWelcome';
import { slackInvite } from '@/emails/slackInvite';
import { welcome } from '@/emails/welcome';
import {
	recordEvent,
	recordOutcome,
	transitionAndRecord,
	type ApplicationSubject,
	type TransitionEventInput,
} from '@/lib/history/eventLog';
import { reportHandled } from '@/lib/monitoring/reportHandled';
import type { Outbound } from '@/lib/outbound';
import {
	getPartner,
	PARTNER_WELCOME,
	partnerBalance,
	redeem,
} from '@/lib/partners/partners';
import {
	claimInvite,
	completeInvite,
	type ClaimedInvite,
} from '@/lib/volunteers/invites';
import { siteUrl } from '@/util/url.server';

import { suspectSpam } from '@/util/forms/spamHeuristics';

import {
	QUARANTINE_STATUSES,
	QUEUE_STATUSES,
	STATUS_LABELS,
	can,
	type LifecycleAction,
} from './applicationStatuses';
import { applicationSubject, getApplication } from './applications';
import {
	createSlackInviteToken,
	expireSlackInviteToken,
	supersedeSlackInviteTokens,
} from './inviteTokens';

/**
 * The Application lifecycle: every write to a Membership Application's status,
 * and the one place its rules live. The transition table is in
 * `applicationStatuses.ts` (client-safe, so the action panel reads it too);
 * this module refuses anything off it, owns the send-first ordering and the
 * token rollback behind each email, and writes the application `/join` creates.
 * The panel only offers what the table allows, but a server action is
 * reachable without the panel, so `open()` checks it again — closing twice
 * would also write a second event over the first one's timestamp.
 *
 * Authorization is not here. Each admin action opens with its own permission
 * check — docs/adr 0003 and 0006 put it in the action, so a new action that
 * forgets it is refused rather than open to every role — and hands this module
 * the actor. Slack announcements stay with the caller too, after the write
 * (docs/adr/0005).
 */

/** Who is acting: the signed-in user's id (null when the user row is gone) and the address a copy goes to. */
export type Actor = { userId: string | null; email: string };

/**
 * `done`: carries the send's `warning`, a rejected cc, when there is one.
 * `wrong-status`: the table does not allow the action from `status`.
 * `changed`: the row moved between the read and the write, and nothing went
 * out. `stranded`: the same, but the email had already gone. `already-recorded`:
 * attendance was already there. `already-active`: the same email has a live
 * application. `name` is the applicant's, for copy that names them.
 */
export type Outcome =
	| { kind: 'done'; warning?: string }
	| { kind: 'not-found' }
	| { kind: 'wrong-status'; status: ApplicationStatus }
	| { kind: 'changed'; name: string }
	| { kind: 'stranded'; name: string }
	| { kind: 'email-failed'; outbound: Extract<Outbound, { ok: false }> }
	| { kind: 'already-recorded' }
	| { kind: 'already-active'; name: string }
	| { kind: 'invalid-note'; message: string };

type Of<K extends Outcome['kind']> = Extract<Outcome, { kind: K }>;

type SendOptions = { copyMe: boolean };

type Application = NonNullable<Awaited<ReturnType<typeof getApplication>>>;

type Opened = { application: Application; subject: ApplicationSubject };

/**
 * The row and its Subject, or the outcome that ends the operation: the id is
 * unknown, or the table does not allow `action` from the row's status.
 */
async function open(
	applicationId: string,
	action: LifecycleAction,
): Promise<Opened | Of<'not-found' | 'wrong-status'>> {
	const application = await getApplication(applicationId);
	if (!application) return { kind: 'not-found' };
	if (!can(application.status, action)) {
		return { kind: 'wrong-status', status: application.status };
	}
	return { application, subject: applicationSubject(applicationId) };
}

function isOutcome(opened: Opened | Outcome): opened is Outcome {
	return 'kind' in opened;
}

/**
 * One email to the applicant, whose failure is History. `what` is how History
 * names the send — "Coffee invite" — and `rollback` kills anything minted to
 * go in it before the failure is reported.
 */
async function emailApplicant<P extends object>(
	{ application, subject }: Opened,
	actor: Actor,
	{ copyMe }: SendOptions,
	what: string,
	template: EmailTemplate<P>,
	props: P,
	rollback?: () => Promise<unknown>,
): Promise<Outbound> {
	const sent = await sendEmail(template, props, {
		to: application.email,
		cc: copyMe ? actor.email : null,
	});
	if (sent.ok) return sent;

	await rollback?.();
	await recordOutcome(subject, {
		channel: 'email',
		outbound: sent,
		what: `${what} to ${application.email}`,
		actorUserId: actor.userId,
	});
	return sent;
}

/**
 * The status change that follows a send, and never precedes it: reversed, a
 * failed send leaves the applicant marked as invited with no email and the
 * maintainer no way to tell.
 *
 * Null means the row moved and the caller carries on. Otherwise the race was
 * lost — the email has gone regardless, so History says so and `rollback`
 * kills a link this request is no longer entitled to — and the caller hands
 * the answer back. A transition that throws instead is rolled back the same
 * way before the error propagates: the row did not move, so the emailed
 * link would admit someone who is not a member.
 */
async function transitionAfterSend(
	{ application, subject }: Opened,
	actor: Actor,
	from: ApplicationStatus,
	patch: Partial<typeof membershipApplication.$inferInsert>,
	event: Omit<TransitionEventInput<ApplicationSubject>, 'actorUserId'>,
	stranded: string,
	rollback?: () => Promise<unknown>,
): Promise<Of<'stranded'> | null> {
	let moved: boolean;
	try {
		moved = await transitionAndRecord(subject, from, patch, {
			...event,
			actorUserId: actor.userId,
		});
	} catch (error) {
		try {
			await rollback?.();
		} catch (rollbackError) {
			console.error('Failed to roll back after a transition threw', {
				applicationId: subject.id,
				error: rollbackError,
			});
		}
		throw error;
	}
	if (moved) return null;

	await rollback?.();
	await recordEvent(subject, {
		actorUserId: actor.userId,
		type: 'email_sent',
		body: stranded,
	});
	return { kind: 'stranded', name: application.name };
}

export async function coffeeInviteApplicant(
	applicationId: string,
	actor: Actor,
	options: SendOptions,
): Promise<
	Of<'done' | 'not-found' | 'wrong-status' | 'email-failed' | 'stranded'>
> {
	const opened = await open(applicationId, 'coffeeInvite');
	if (isOutcome(opened)) return opened;
	const { application } = opened;

	const sent = await emailApplicant(
		opened,
		actor,
		options,
		'Coffee invite',
		coffeeInvite,
		{},
	);
	if (!sent.ok) return { kind: 'email-failed', outbound: sent };

	const stranded = await transitionAfterSend(
		opened,
		actor,
		'waitlisted',
		{ status: 'coffee_invited', coffeeInvitedAt: new Date() },
		{
			type: 'coffee_invited',
			body: `Coffee invite emailed to ${application.email}`,
		},
		`Coffee invite emailed to ${application.email}, but the application had already left Waitlisted`,
	);
	return stranded ?? { kind: 'done', warning: sent.warning };
}

export async function recordAttendance(
	applicationId: string,
	actor: Actor,
): Promise<
	Of<'done' | 'not-found' | 'wrong-status' | 'already-recorded' | 'changed'>
> {
	const opened = await open(applicationId, 'recordAttendance');
	if (isOutcome(opened)) return opened;
	const { application, subject } = opened;

	// The status does not change when attendance is recorded, so the status
	// fence alone lets two clicks both overwrite the date and each write an
	// event. The write itself requires the date to still be unset; a read
	// beforehand would let two requests both pass it.
	const recorded = await transitionAndRecord(
		subject,
		'coffee_invited',
		{ coffeeAttendedAt: new Date() },
		{
			actorUserId: actor.userId,
			type: 'attendance_recorded',
			body: 'Attended a Coffee',
		},
		isNull(membershipApplication.coffeeAttendedAt),
	);
	if (recorded) return { kind: 'done' };

	const current = await getApplication(applicationId);
	if (current?.coffeeAttendedAt) return { kind: 'already-recorded' };
	return { kind: 'changed', name: application.name };
}

export async function approve(
	applicationId: string,
	actor: Actor,
	options: SendOptions,
): Promise<
	Of<'done' | 'not-found' | 'wrong-status' | 'email-failed' | 'stranded'>
> {
	const opened = await open(applicationId, 'approve');
	if (isOutcome(opened)) return opened;
	const { application, subject } = opened;

	// The token has to exist before the email that carries it, so every exit
	// below that does not make a member expires it: a timed-out send may still
	// have delivered a working link, and /join-slack checks only the token.
	// Another approval may be racing this one, and its link must survive if
	// it wins. The loser expires its own.
	const { id: tokenId, token } = await createSlackInviteToken(applicationId);
	const expireToken = () => expireSlackInviteToken(tokenId, new Date());

	const welcomeSent = await emailApplicant(
		opened,
		actor,
		options,
		'Welcome email',
		welcome,
		{
			name: application.name,
			inviteUrl: `${siteUrl()}/join-slack?code=${token}`,
		},
		expireToken,
	);
	if (!welcomeSent.ok) return { kind: 'email-failed', outbound: welcomeSent };

	const now = new Date();
	const stranded = await transitionAfterSend(
		opened,
		actor,
		'coffee_invited',
		{
			status: 'member',
			approvedAt: now,
			coffeeAttendedAt: application.coffeeAttendedAt ?? now,
		},
		{
			type: 'approved',
			body: `Membership approved; welcome email with Slack invite sent to ${application.email}`,
		},
		`Welcome email with Slack invite sent to ${application.email}, but the application had already left Coffee invited; the Slack link has been invalidated`,
		expireToken,
	);
	if (stranded) return stranded;

	// Complete the Invite that produced this application, if any. After the
	// status change and not fatal: the applicant has already been approved and
	// emailed. A maintainer has to finish it by hand, so it is reported and
	// left in History.
	if (application.inviteId) {
		try {
			await completeInvite(application.inviteId);
		} catch (error) {
			console.error('Failed to complete an invite', {
				applicationId,
				error,
			});
			reportHandled(error, { area: 'waitlist' });
			try {
				await recordEvent(subject, {
					actorUserId: actor.userId,
					type: 'invite_completion_failed',
					body: 'The Invite behind this application could not be marked completed',
				});
			} catch (recordError) {
				reportHandled(recordError, { area: 'waitlist' });
			}
		}
	}

	return { kind: 'done', warning: welcomeSent.warning };
}

/**
 * A fresh Slack invite for someone who is already a member: the first link
 * was consumed by a scanner, expired unread, or went to a spam folder. Once
 * the new link has gone the previous one stops working, so a link that went
 * astray cannot be redeemed by whoever finds it — but only once it has gone:
 * superseding before the send would leave a member whose re-send failed with
 * no working link at all. No status changes, so the send-first rule has
 * nothing to protect; the event is what records that a second link is out.
 */
export async function resendSlackInvite(
	applicationId: string,
	actor: Actor,
	options: SendOptions,
): Promise<Of<'done' | 'not-found' | 'wrong-status' | 'email-failed'>> {
	const opened = await open(applicationId, 'resendSlackInvite');
	if (isOutcome(opened)) return opened;

	return reissueSlackInvite(
		opened,
		actor,
		options,
		{ send: 'Slack invite re-send', sent: 'Slack invite re-sent' },
		slackInvite,
		(inviteUrl) => ({ name: opened.application.name, inviteUrl }),
	);
}

/**
 * `resendSlackInvite` for a Partner Member (docs/adr/0021); anything not a
 * `member` with a Partner is `wrong-status`.
 */
export async function resendPartnerWelcome(
	applicationId: string,
	actor: Actor,
): Promise<Of<'done' | 'not-found' | 'wrong-status' | 'email-failed'>> {
	const application = await getApplication(applicationId);
	if (!application) return { kind: 'not-found' };
	if (application.status !== 'member' || !application.partnerId) {
		return { kind: 'wrong-status', status: application.status };
	}
	const held = await getPartner(application.partnerId);
	if (!held) return { kind: 'wrong-status', status: application.status };

	return reissueSlackInvite(
		{ application, subject: applicationSubject(applicationId) },
		actor,
		{ copyMe: false },
		{
			send: `${PARTNER_WELCOME} re-send`,
			sent: `${PARTNER_WELCOME} re-sent`,
		},
		partnerWelcome,
		(inviteUrl) => ({
			name: application.name,
			partnerName: held.name,
			inviteUrl,
		}),
	);
}

async function reissueSlackInvite<P extends object>(
	opened: Opened,
	actor: Actor,
	options: SendOptions,
	wording: { send: string; sent: string },
	template: EmailTemplate<P>,
	props: (inviteUrl: string) => P,
): Promise<Of<'done' | 'email-failed'>> {
	const { application, subject } = opened;
	const applicationId = subject.id;

	const minted = await createSlackInviteToken(applicationId);
	const sent = await emailApplicant(
		opened,
		actor,
		options,
		wording.send,
		template,
		props(`${siteUrl()}/join-slack?code=${minted.token}`),
		// Only this request's link: the previous one is still the one the
		// member holds.
		() => expireSlackInviteToken(minted.id, new Date()),
	);
	if (!sent.ok) return { kind: 'email-failed', outbound: sent };

	// The email has gone, so a supersession that fails is not an error page:
	// the send is recorded either way, and History says the old link is still
	// live so a maintainer can re-send once more to retire it.
	let what = `${wording.sent} to ${application.email}`;
	try {
		await supersedeSlackInviteTokens(applicationId, minted, new Date());
	} catch (error) {
		console.error('Failed to supersede the previous Slack invite links', {
			applicationId,
			error,
		});
		what += ' — the previous link is still live';
	}
	await recordOutcome(subject, {
		channel: 'email',
		outbound: sent,
		what,
		actorUserId: actor.userId,
	});

	return { kind: 'done', warning: sent.warning };
}

/** Decline or withdraw. */
export async function close(
	applicationId: string,
	actor: Actor,
	{
		status,
		note,
	}: {
		status: Extract<ApplicationStatus, 'declined' | 'withdrawn'>;
		note: string | null;
	},
): Promise<
	Of<'done' | 'not-found' | 'wrong-status' | 'invalid-note' | 'changed'>
> {
	const opened = await open(applicationId, 'close');
	if (isOutcome(opened)) return opened;
	const { application, subject } = opened;

	// The note is optional, but one that is given is held to the same rules
	// as a History note — checked before the status changes, so an over-long
	// reason is refused rather than closing the application without it.
	let body: string | null = null;
	if (note?.trim()) {
		const checked = checkNote(note);
		if (!checked.ok) return { kind: 'invalid-note', message: checked.message };
		body = checked.body;
	}

	const closed = await transitionAndRecord(
		subject,
		application.status,
		{ status, closedAt: new Date() },
		{
			actorUserId: actor.userId,
			type: status === 'declined' ? 'declined' : 'withdrawn',
			body,
		},
	);
	if (!closed) return { kind: 'changed', name: application.name };

	return { kind: 'done' };
}

/**
 * Not spam: move a Quarantined application to the Waitlist. `submittedAt` is
 * kept as the place in the queue, so the applicant loses nothing for the
 * detour. No email goes out; nothing was ever promised.
 *
 * Refused when the same email already has a live application — the real
 * person may have applied again after a bot used their address — since
 * releasing would put two rows for one person in the queue. Decline this one.
 */
export async function release(
	applicationId: string,
	actor?: Actor,
): Promise<
	Of<'done' | 'not-found' | 'wrong-status' | 'changed' | 'already-active'>
> {
	const opened = await open(applicationId, 'release');
	if (isOutcome(opened)) return opened;
	const { application, subject } = opened;

	if (await liveApplicationFor(application.email)) {
		return { kind: 'already-active', name: application.name };
	}

	const released = await transitionAndRecord(
		subject,
		'suspected_spam',
		{ status: 'waitlisted', waitlistedAt: application.submittedAt },
		{
			actorUserId: actor?.userId ?? null,
			type: 'waitlisted',
			body: 'Not spam — moved to the Waitlist',
		},
	);
	if (!released) return { kind: 'changed', name: application.name };

	return { kind: 'done' };
}

/**
 * Serialise writers for one email until the transaction ends, so the
 * duplicate check that follows sees whatever the other one committed
 * (docs/adr/0021). `hashtext` collisions only cost a wait.
 */
async function lockEmail(tx: Transaction, email: string): Promise<void> {
	await tx.execute(
		sql`select pg_advisory_xact_lock(hashtext(${email.toLowerCase()}))`,
	);
}

/** Whether this email already has an application waiting, invited or a member. */
async function liveApplicationFor(
	email: string,
	executor: Database | Transaction = db(),
): Promise<boolean> {
	const [live] = await executor
		.select({ id: membershipApplication.id })
		.from(membershipApplication)
		.where(
			and(
				sql`lower(${membershipApplication.email}) = ${email.toLowerCase()}`,
				inArray(membershipApplication.status, [...QUEUE_STATUSES, 'member']),
			),
		)
		.limit(1);
	return Boolean(live);
}

/**
 * What an applicant fills in. Consent is recorded as given at submission, so
 * the caller has validated the agreement before it gets here.
 */
export type Submission = {
	name: string;
	email: string;
	pronouns?: string;
	githubUsername?: string;
	howDidYouHear?: string;
	journey?: string;
	codeInterests?: string;
	virtualCoffee?: string;
	/** Typing, pointer, paste and input events the form saw; 0 is none. */
	interaction: number;
};

export type Submitted =
	| {
			kind: 'submitted';
			applicationId: string;
			claimed: ClaimedInvite | null;
			/** Held in Quarantine as suspected spam instead of joining the Waitlist. */
			flagged: boolean;
	  }
	| { kind: 'duplicate' }
	| { kind: 'quarantined-repeat' };

const SIGNAL_BODIES = {
	name: 'Name looks machine-generated',
	email: 'Email looks like a Gmail dot-trick address',
	interaction: 'No typing or pointer activity on the form',
} as const;

/**
 * A new application from `/join`, on the Waitlist — or in Quarantine when
 * `suspectSpam` flags the name, email or interaction, unless a Claim Link was redeemed. The
 * Slack announcement is the caller's, after this returns (docs/adr/0005).
 */
export async function submit(
	input: Submission,
	claimToken: string | null,
): Promise<Submitted> {
	const now = new Date();

	/**
	 * One application per person in the pipeline. Someone who was declined,
	 * withdrew or lapsed can apply again; someone already waiting, invited or
	 * a member gets told so instead of a second row for a reviewer to notice.
	 *
	 * Checked under the per-email lock before the Claim Link is redeemed, so
	 * nothing is written or burned and a racing partner join cannot slip a
	 * second row in. A lookup and not a unique index: the imported history
	 * holds duplicates.
	 *
	 * The message does tell a caller whether an address is in the pipeline.
	 * Accepted: this is a community waitlist behind the edge rate limit
	 * (netlify/edge-functions/rate-limit-join.ts), and telling someone they
	 * already applied is worth more than hiding that from a prober.
	 */
	return db().transaction(async (tx): Promise<Submitted> => {
		await lockEmail(tx, input.email);
		if (await liveApplicationFor(input.email, tx)) {
			return { kind: 'duplicate' };
		}

		let claimed: ClaimedInvite | null = null;
		/**
		 * Redeem the Claim Link and write the application together. A racing
		 * second submission finds nothing to claim and is written as a Waitlist
		 * signup. The shared transaction is what stops a failed insert burning
		 * the Invite: the applicant would lose both their answers and their
		 * friend's invite, having done nothing wrong.
		 */
		if (claimToken) claimed = await claimInvite(claimToken, now, tx);

		/**
		 * A redeemed Invite skips the heuristic: a Volunteer vouched for this
		 * person, and quarantining would burn the Invite while hiding the
		 * application from the queue.
		 */
		const signal = claimed ? null : suspectSpam(input);

		/**
		 * A bot retrying a quarantined address must not pile up rows, and the
		 * reply must not reveal anything (unlike `duplicate`, which names the
		 * pipeline): the caller shows the ordinary thank-you page. Only a suspect
		 * submission is swallowed — anyone can type someone else's address, so a
		 * quarantined row must not stop the real person applying. Checked after
		 * the claim, so a made-up Claim Link does not get a bot past it; nothing
		 * was claimed, so returning here writes nothing.
		 */
		if (signal) {
			const [quarantined] = await tx
				.select({ id: membershipApplication.id })
				.from(membershipApplication)
				.where(
					and(
						sql`lower(${membershipApplication.email}) = ${input.email.toLowerCase()}`,
						inArray(membershipApplication.status, QUARANTINE_STATUSES),
					),
				)
				.limit(1);
			if (quarantined) return { kind: 'quarantined-repeat' };
		}
		const status = signal ? 'suspected_spam' : 'waitlisted';

		const [row] = await tx
			.insert(membershipApplication)
			.values({
				name: input.name,
				email: input.email,
				pronouns: input.pronouns ?? null,
				githubUsername: input.githubUsername || null,
				howDidYouHear: input.howDidYouHear ?? null,
				journey: input.journey ?? null,
				codeInterests: input.codeInterests ?? null,
				virtualCoffee: input.virtualCoffee ?? null,
				status,
				/**
				 * An expired or already-used link still produces an application, as
				 * a Waitlist signup. Refusing it would throw away the long answers
				 * they just wrote over a link they had no way to check.
				 */
				source: claimed ? 'volunteer_invite' : 'waitlist_signup',
				isPriority: Boolean(claimed),
				inviteId: claimed ? claimed.id : null,
				referrer: claimed ? claimed.inviterName : null,
				agreedToCocAt: now,
				submittedAt: now,
				waitlistedAt: signal ? null : now,
			})
			.returning({ id: membershipApplication.id });

		await recordEvent(
			applicationSubject(row.id),
			{
				type: 'submitted',
				toStatus: status,
				body: claimed
					? `Application submitted from an invite by ${claimed.inviterName ?? 'a volunteer'}`
					: 'Application submitted',
			},
			tx,
		);
		if (signal) {
			await recordEvent(
				applicationSubject(row.id),
				{
					type: 'flagged_as_spam',
					body: SIGNAL_BODIES[signal],
				},
				tx,
			);
		}

		return {
			kind: 'submitted',
			applicationId: row.id,
			claimed,
			flagged: signal !== null,
		};
	});
}

/**
 * `inactive` includes losing the last slot between render and submit; nothing
 * was saved. `already_member` spends nothing. A failed `emailed` is already in
 * History (docs/adr/0021).
 */
export type PartnerJoin =
	| {
			kind: 'joined';
			applicationId: string;
			partner: Partner;
			promoted: boolean;
			emailed: Outbound;
	  }
	| { kind: 'inactive' }
	| { kind: 'already_member' };

/** Statuses a Partner Link promotes; `withdrawn` and `lapsed` get a new application. */
const PROMOTABLE_STATUSES: ApplicationStatus[] = [
	'waitlisted',
	'coffee_invited',
	'declined',
	'suspected_spam',
];

/** Thrown inside the transaction so a lost race for the last slot rolls the application back. */
class PartnerInactive extends Error {}

/**
 * The helpers below write with `tx.update` + `recordEvent` rather than
 * `transitionAndRecord()`, which opens its own transaction and so cannot share
 * the Partner's.
 */

/** The Partner for `code`, row-locked, or null when unknown, rotated away or disabled. */
async function lockActivePartner(
	tx: Transaction,
	code: string,
): Promise<Partner | null> {
	const [held] = await tx
		.select()
		.from(partner)
		.where(eq(partner.code, code))
		.for('update');
	return held && held.disabledAt === null ? held : null;
}

/**
 * Older open duplicates would sit in the queue beside the new Member; close
 * them as `withdrawn`. A `declined` one is already closed.
 */
async function closeOlderDuplicates(
	tx: Transaction,
	existing: MembershipApplication[],
	keep: MembershipApplication | undefined,
	held: Partner,
	now: Date,
): Promise<void> {
	// `existing` is newest first; the kept row's own Invite is completed by `promoteExisting`.
	let completesInvite = !keep?.inviteId;
	for (const stale of existing) {
		if (
			stale.id === keep?.id ||
			!PROMOTABLE_STATUSES.includes(stale.status) ||
			stale.status === 'declined'
		) {
			continue;
		}
		await tx
			.update(membershipApplication)
			.set({ status: 'withdrawn', closedAt: now })
			.where(eq(membershipApplication.id, stale.id));
		if (completesInvite && stale.inviteId) {
			await completeInvite(stale.inviteId, tx);
			completesInvite = false;
		}
		await recordEvent(
			applicationSubject(stale.id),
			{
				type: 'withdrawn',
				fromStatus: stale.status,
				toStatus: 'withdrawn',
				body: `Closed: the applicant joined through the ${held.name} Partner Link on another application`,
			},
			tx,
		);
	}
}

/** Move `promoting` to `member` under `held`; returns its id. */
async function promoteExisting(
	tx: Transaction,
	promoting: MembershipApplication,
	held: Partner,
	input: Submission,
	now: Date,
): Promise<string> {
	await tx
		.update(membershipApplication)
		.set({
			status: 'member',
			source: 'partner_invite',
			partnerId: held.id,
			approvedAt: now,
			closedAt: null,
			agreedToCocAt: promoting.agreedToCocAt ?? now,
			// What they just typed wins; a blank keeps the earlier answer.
			// The email stays: it is how the row was found.
			name: input.name || promoting.name,
			pronouns: input.pronouns || promoting.pronouns,
			githubUsername: input.githubUsername || promoting.githubUsername,
			journey: input.journey || promoting.journey,
			codeInterests: input.codeInterests || promoting.codeInterests,
			virtualCoffee: input.virtualCoffee || promoting.virtualCoffee,
		})
		.where(eq(membershipApplication.id, promoting.id));
	// The Claim Link that produced this row is now complete, as approve() does.
	if (promoting.inviteId) await completeInvite(promoting.inviteId, tx);
	await recordEvent(
		applicationSubject(promoting.id),
		{
			type: 'partner_promoted',
			fromStatus: promoting.status,
			toStatus: 'member',
			body: `Promoted from ${STATUS_LABELS[promoting.status].toLowerCase()} through the ${held.name} Partner Link`,
		},
		tx,
	);
	return promoting.id;
}

/** A new `member` application under `held`; returns its id. */
async function insertPartnerMember(
	tx: Transaction,
	held: Partner,
	input: Submission,
	now: Date,
): Promise<string> {
	const [row] = await tx
		.insert(membershipApplication)
		.values({
			name: input.name,
			email: input.email,
			pronouns: input.pronouns ?? null,
			githubUsername: input.githubUsername || null,
			// The Partner is how they heard; the form does not ask.
			howDidYouHear: null,
			journey: input.journey ?? null,
			codeInterests: input.codeInterests ?? null,
			virtualCoffee: input.virtualCoffee ?? null,
			status: 'member',
			source: 'partner_invite',
			partnerId: held.id,
			agreedToCocAt: now,
			submittedAt: now,
			approvedAt: now,
		})
		.returning({ id: membershipApplication.id });
	await recordEvent(
		applicationSubject(row.id),
		{
			type: 'partner_joined',
			toStatus: 'member',
			body: `Joined through the ${held.name} Partner Link`,
		},
		tx,
	);
	return row.id;
}

/**
 * Join as a member through a Partner Link, skipping the Waitlist, the Coffee
 * and `suspectSpam` (docs/adr/0021). The slot is spent last so a refusal rolls
 * the write back; the welcome email follows the commit (docs/adr/0005).
 */
export async function joinThroughPartner(
	input: Submission,
	code: string,
): Promise<PartnerJoin> {
	const now = new Date();

	type Written = {
		kind: 'written';
		applicationId: string;
		partner: Partner;
		promoted: boolean;
		token: string;
	};
	let written: Written | Exclude<PartnerJoin, { kind: 'joined' }>;
	try {
		written = await db().transaction(async (tx) => {
			const held = await lockActivePartner(tx, code);
			if (!held) return { kind: 'inactive' } as const;
			if ((await partnerBalance(held.id, tx)) < 1) {
				return { kind: 'inactive' } as const;
			}
			await lockEmail(tx, input.email);

			const existing = await tx
				.select()
				.from(membershipApplication)
				.where(
					sql`lower(${membershipApplication.email}) = ${input.email.toLowerCase()}`,
				)
				.orderBy(
					desc(membershipApplication.submittedAt),
					desc(membershipApplication.id),
				)
				.for('update');
			if (existing.some((row) => row.status === 'member')) {
				return { kind: 'already_member' } as const;
			}
			const promoting = existing.find((row) =>
				PROMOTABLE_STATUSES.includes(row.status),
			);

			await closeOlderDuplicates(tx, existing, promoting, held, now);
			const applicationId = promoting
				? await promoteExisting(tx, promoting, held, input, now)
				: await insertPartnerMember(tx, held, input, now);

			const redeemed = await redeem(tx, held.id, applicationId);
			if (!redeemed.ok) throw new PartnerInactive();

			const { token } = await createSlackInviteToken(applicationId, tx);
			return {
				kind: 'written',
				applicationId,
				partner: held,
				promoted: Boolean(promoting),
				token,
			} as const;
		});
	} catch (error) {
		if (error instanceof PartnerInactive) return { kind: 'inactive' };
		throw error;
	}
	if (written.kind !== 'written') return written;

	const { applicationId, partner: joinedPartner, promoted, token } = written;
	const emailed = await sendEmail(
		partnerWelcome,
		{
			name: input.name,
			partnerName: joinedPartner.name,
			inviteUrl: `${siteUrl()}/join-slack?code=${token}`,
		},
		{ to: input.email },
	);
	await recordOutcome(applicationSubject(applicationId), {
		channel: 'email',
		outbound: emailed,
		what: `${PARTNER_WELCOME} email to ${input.email}`,
	});
	return {
		kind: 'joined',
		applicationId,
		partner: joinedPartner,
		promoted,
		emailed,
	};
}
