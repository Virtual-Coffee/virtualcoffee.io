import Link from 'next/link';

import DefaultLayout from '@/components/layouts/DefaultLayout';
import { resourceHref } from '@/util/resourceHref';
import { single } from '@/util/searchParams';

export const metadata = {
	title: 'You’re in',
	description: `You're now a member of Virtual Coffee.`,
};

/** Where a Partner Link lands once the applicant is a member. */
export default async function Welcome({
	searchParams,
}: {
	searchParams: Promise<{ emailed?: string | string[] }>;
}) {
	// `?emailed=0` is set when the welcome email failed to send.
	const emailed = single((await searchParams).emailed) !== '0';

	return (
		<DefaultLayout simple Hero="UndrawShowingSupport">
			<div className="prose">
				<div className="lead">
					<h1>You&rsquo;re in</h1>
					{emailed ? (
						<p>
							Welcome to Virtual Coffee! We&rsquo;ve emailed you an invite to
							our Slack, along with the handbook and the times we meet. If it
							doesn&rsquo;t arrive in a few minutes, check your spam folder.
						</p>
					) : (
						<p>
							Welcome to Virtual Coffee! We couldn&rsquo;t send your Slack
							invite email just now. A maintainer will re-send it, or you can
							email hello@virtualcoffee.io and we&rsquo;ll get you in.
						</p>
					)}
					<p>
						While you wait, the{' '}
						<Link
							href={resourceHref(
								'/resources/virtual-coffee-handbook/join-virtual-coffee',
							)}
						>
							FAQ about joining Virtual Coffee
						</Link>{' '}
						is a good read.
					</p>
					<p>
						Please direct any questions you have to hello@virtualcoffee.io.
						We&rsquo;re glad you&rsquo;re here!
					</p>
				</div>
			</div>
		</DefaultLayout>
	);
}
