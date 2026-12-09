import Link from 'next/link';
import type { Route } from 'next';
import type { ReactNode } from 'react';

import type { ActionFailure } from '@/components/ActionDialog';
import type { ApplicationSource, ApplicationStatus } from '@/db';
import { STATUS_LABELS } from '@/lib/waitlist/applicationStatuses';

export { STATUS_LABELS };

// `lapsed` is deliberately muted rather than red: nobody decided anything, and
// colouring it like a rejection would misrepresent ~1,378 people.
const STATUS_CLASSES: Record<ApplicationStatus, string> = {
	waitlisted: 'text-bg-warning',
	coffee_invited: 'text-bg-info',
	member: 'text-bg-success',
	declined: 'text-bg-danger',
	withdrawn: 'text-bg-secondary',
	lapsed: 'text-bg-light border',
	// Dark, not warning (that is `waitlisted`) and not danger (a decision): held,
	// not judged.
	suspected_spam: 'text-bg-dark',
};

export function StatusBadge({ status }: { status: ApplicationStatus }) {
	return (
		<span className={`badge ${STATUS_CLASSES[status]}`}>
			{STATUS_LABELS[status]}
		</span>
	);
}

const SOURCE_LABELS: Record<
	ApplicationSource,
	{ label: string; badge: string }
> = {
	waitlist_signup: { label: 'Waitlist signup', badge: 'text-bg-light border' },
	volunteer_invite: { label: 'Volunteer invite', badge: 'text-bg-primary' },
	partner_invite: { label: 'Partner', badge: 'text-bg-info' },
};

export function SourceBadge({
	source,
	partnerName,
}: {
	source: ApplicationSource;
	partnerName?: string | null;
}) {
	return (
		<span className={`badge ${SOURCE_LABELS[source].badge}`}>
			{sourceLabel(source, partnerName)}
		</span>
	);
}

export function statusLabel(status: ApplicationStatus) {
	return STATUS_LABELS[status];
}

/**
 * The same words `SourceBadge` uses, without the badge, for details lists.
 */
export function sourceLabel(
	source: ApplicationSource,
	partnerName?: string | null,
) {
	if (source === 'partner_invite' && partnerName) {
		return `Partner: ${partnerName}`;
	}
	return SOURCE_LABELS[source].label;
}

/**
 * Why a row on the User Management screen has no user behind it yet.
 *
 * `pending` is the normal case — a Pending Grant waiting for its first
 * sign-in. `stranded` is the rare one: they signed in, but the claim did not
 * apply; the row shows the roles somebody chose for them, and saving it applies
 * them.
 */
export function AccessStateBadge({ state }: { state: 'pending' | 'stranded' }) {
	return state === 'pending' ? (
		<span className="badge text-bg-light border">
			Hasn&rsquo;t signed in yet
		</span>
	) : (
		<span className="badge text-bg-warning">Grant not applied</span>
	);
}

/**
 * Pinned to UTC, and the time says so. These run on the server for the
 * detail pages and in the browser for the tables and timelines, and a format
 * that follows the local zone renders differently in each — a hydration
 * mismatch at best, and a date that moves by a day for a maintainer west of
 * Greenwich at worst.
 */
const DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
	day: 'numeric',
	month: 'short',
	year: 'numeric',
	timeZone: 'UTC',
});

export function formatDate(value: Date | null) {
	return value ? DATE_FORMAT.format(value) : '—';
}

const DATE_TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
	day: 'numeric',
	month: 'short',
	year: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
	timeZone: 'UTC',
	timeZoneName: 'short',
});

export function formatDateTime(value: Date | null) {
	return value ? DATE_TIME_FORMAT.format(value) : '—';
}

const GITHUB_REF = /^\/([^/]+)\/([^/]+)\/(?:issues|pull)\/(\d+)\/?$/;

/** `owner/repo#123` for a GitHub issue or pull URL; anything else unchanged. */
export function githubRefLabel(url: string) {
	if (!URL.canParse(url)) return url;
	const { hostname, pathname } = new URL(url);
	const match = hostname === 'github.com' && GITHUB_REF.exec(pathname);
	return match ? `${match[1]}/${match[2]}#${match[3]}` : url;
}

/** The way back to a section's list from one of its detail pages. */
export function Breadcrumb({
	parent,
	current,
	className,
}: {
	parent: { href: Route; label: string };
	current: ReactNode;
	className?: string;
}) {
	return (
		<nav aria-label="Breadcrumb" className={className}>
			<ol className="breadcrumb mb-0 small">
				<li className="breadcrumb-item">
					<Link href={parent.href}>{parent.label}</Link>
				</li>
				<li className="breadcrumb-item active" aria-current="page">
					{current}
				</li>
			</ol>
		</nav>
	);
}

/** Shown where a control would be, for a viewer who holds `read` but not `manage`. */
export function ReadOnlyNotice() {
	return (
		<p className="small text-body-secondary mb-0">
			You have read-only access to this section.
		</p>
	);
}

/**
 * Whether anything was emailed is the thing the maintainer needs in order to
 * decide about retrying, so it is stated outright rather than left to be
 * inferred.
 */
export function EmailRetryAdvice({
	result,
	email,
	notSent,
}: {
	result: ActionFailure;
	email: string;
	/** What to say when the email definitely did not go out. */
	notSent: string;
}) {
	return 'emailSent' in result ? (
		<p className="mb-0 small">
			{result.emailSent === false
				? notSent
				: result.emailSent === 'unknown'
					? `We can’t confirm whether the email went out. Check with ${email} before retrying, or you may email them twice.`
					: 'An email was already sent — read the message above before retrying.'}
		</p>
	) : null;
}

/**
 * One free-text answer from a form, or the fact that it was skipped. The
 * heading level follows the screen: the detail page's are h2, the drawer's
 * sit under the drawer's own heading.
 */
export function Answer({
	label,
	value,
	heading: Heading = 'h2',
	spacing = 'mb-4',
}: {
	label: string;
	value: string | null;
	heading?: 'h2' | 'h3';
	spacing?: 'mb-3' | 'mb-4';
}) {
	return (
		<section className={spacing}>
			<Heading className="h6 text-body-secondary">{label}</Heading>
			{value ? (
				<p className="admin-answer mb-0">{value}</p>
			) : (
				<p className="text-body-secondary fst-italic mb-0">No answer given</p>
			)}
		</section>
	);
}
