import DefaultLayout from '@/components/layouts/DefaultLayout';
import { partnerForCode } from '@/lib/partners/partners';
import { inviteForClaimToken } from '@/lib/volunteers/invites';
import { createMetaData } from '@/util/createMetaData.server';
import { issueTimestamp } from '@/util/forms/spamGuard';
import { resourceHref } from '@/util/resourceHref';
import { single } from '@/util/searchParams';
import Link from 'next/link';

import { JoinForm } from './form';

// The spam guard signs a per-render token that prerendering would bake in.
export const dynamic = 'force-dynamic';

export async function generateMetadata() {
	return await createMetaData({
		title: 'Join Virtual Coffee',
		description: `Virtual Coffee is an intimate community that welcomes people at all stages of their tech journey.`,
		Hero: 'UndrawTeamSpirit',
	});
}

export default async function Join({
	searchParams,
}: {
	searchParams: Promise<{
		invite?: string | string[];
		partner?: string | string[];
	}>;
}) {
	const params = await searchParams;
	const partnerCode = single(params.partner);
	const invite = single(params.invite);

	/**
	 * A Partner Link is looked up without spending a slot, like a Claim Link,
	 * and wins if the URL carries both (the action does the same). One that is
	 * unknown, rotated away, disabled or used up shows a message and no form —
	 * not the waitlist form, which would quietly put them on a queue the
	 * Partner said they skip.
	 */
	const partnerLink = partnerCode ? await partnerForCode(partnerCode) : null;
	if (partnerCode && !partnerLink?.active) {
		return (
			<DefaultLayout
				simple
				Hero="UndrawTeamSpirit"
				heroHeader="Join Virtual Coffee"
				heroSubheader="Learn how to join our community"
			>
				<div className="prose">
					<h2>This link is no longer active</h2>
					<p>
						This invite link has been switched off or has no places left. Ask
						whoever sent it to you for a new one, or{' '}
						<Link href="/join">join the waitlist</Link> instead.
					</p>
				</div>
			</DefaultLayout>
		);
	}

	/**
	 * Looking the Claim Link up here does not spend it — someone can open the
	 * link, close the tab and come back. An unknown, used or expired token
	 * resolves to null and the page is the ordinary waitlist form, which is also
	 * what the action falls back to.
	 */
	const claimed =
		!partnerLink && invite ? await inviteForClaimToken(invite) : null;

	return (
		<DefaultLayout
			simple
			Hero="UndrawTeamSpirit"
			heroHeader="Join Virtual Coffee"
			heroSubheader="Learn how to join our community"
		>
			<div className="prose">
				<div className="lead mb-5">
					<p>
						Virtual Coffee is a community that welcomes people at all stages of
						their tech journey. Our mission is to be a welcoming tech community
						that allows room for growth and mentorship at all levels and to
						create meaningful opportunities for learning, leadership, and
						contribution for everyone.
					</p>
					{!partnerLink && (
						<p>
							We keep the group small on purpose, so there&rsquo;s a waitlist.
							We intentionally keep it that way to preserve what makes Virtual
							Coffee special and support our existing members. As new membership
							becomes available, we&rsquo;ll reach out to those on the waitlist
							to join.
						</p>
					)}
					<p>
						In the meantime, feel free to check out the{' '}
						<Link
							href={resourceHref(
								'/resources/virtual-coffee-handbook/join-virtual-coffee',
							)}
						>
							FAQ about joining Virtual Coffee
						</Link>
						.
					</p>
				</div>

				{partnerLink ? (
					<>
						<h2>Joining through {partnerLink.partner.name}</h2>
						<p>
							{partnerLink.partner.name} invited you, so there&rsquo;s no
							waitlist: you&rsquo;ll be a member as soon as you submit, and
							we&rsquo;ll email you a Slack invite. We still need you to read
							the Code of Conduct.
						</p>
					</>
				) : claimed ? (
					<>
						<h2>You&rsquo;ve been invited</h2>
						<p>
							{claimed.inviterName ?? 'A Virtual Coffee volunteer'} invited you,
							so you skip the waitlist — we&rsquo;ll look at your answers first.
							We still need them, and we still need you to read the Code of
							Conduct.
						</p>
					</>
				) : (
					<>
						<h2>Join the waitlist</h2>
						<p>
							Tell us a bit about you and we&rsquo;ll be in touch when a spot
							opens.
						</p>
					</>
				)}

				<JoinForm
					spamToken={issueTimestamp()}
					claimToken={claimed ? invite : undefined}
					partnerCode={partnerLink ? partnerCode : undefined}
					defaultName={claimed?.inviteeName ?? undefined}
					defaultEmail={claimed?.inviteeEmail ?? undefined}
				/>
			</div>
		</DefaultLayout>
	);
}
