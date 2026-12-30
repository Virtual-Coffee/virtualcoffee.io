import type {
	PartnerHistoryRow,
	WelcomeOutcome,
} from '@/lib/partners/partners';
import { eventLabel } from '@/lib/history/eventLabels';
import { siteUrl } from '@/util/url.server';

const signed = (delta: number) => (delta > 0 ? `+${delta}` : `${delta}`);

/** The History line's title; a redeem's name is rendered beside it, as a link. */
export function historyTitle(row: PartnerHistoryRow): string {
	if (row.kind === 'event') return eventLabel(row.type, 'badge');

	switch (row.reason) {
		case 'grant':
			return `Quota Granted: ${signed(row.delta)}`;
		case 'adjust':
			return `Quota Adjusted: ${signed(row.delta)}`;
		case 'redeem':
			return 'Member Signup';
	}
}

export function PartnerStateBadge({ disabledAt }: { disabledAt: Date | null }) {
	return disabledAt ? (
		<span className="badge text-bg-light border">Disabled</span>
	) : (
		<span className="badge text-bg-success">Active</span>
	);
}

export function WelcomeStatusBadge({ status }: { status: WelcomeOutcome }) {
	if (status === 'sent')
		return <span className="badge text-bg-success">Sent</span>;
	if (status === 'failed')
		return <span className="badge text-bg-danger">Failed</span>;
	return <span className="badge text-bg-light border">Unknown</span>;
}

/** Absolute, because it is pasted into emails and chats. */
export function partnerLinkUrl(code: string): string {
	return `${siteUrl()}/join?partner=${encodeURIComponent(code)}`;
}
