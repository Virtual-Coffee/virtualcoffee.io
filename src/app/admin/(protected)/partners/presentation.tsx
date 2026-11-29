import type { PartnerQuotaMovement } from '@/db';
import { siteUrl } from '@/util/url.server';

/** What a ledger movement was, as a word rather than an enum value. */
export const LEDGER_LABELS: Record<PartnerQuotaMovement['reason'], string> = {
	grant: 'Granted',
	adjust: 'Adjusted',
	redeem: 'Used by a member',
};

export function PartnerStateBadge({ disabledAt }: { disabledAt: Date | null }) {
	return disabledAt ? (
		<span className="badge text-bg-light border">Disabled</span>
	) : (
		<span className="badge text-bg-success">Active</span>
	);
}

/** Absolute, because it is pasted into emails and chats. */
export function partnerLinkUrl(code: string): string {
	return `${siteUrl()}/join?partner=${encodeURIComponent(code)}`;
}
