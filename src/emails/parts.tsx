import { Button, Text } from 'react-email';

import { styles } from '@/lib/email/styles';
import { resourceHref } from '@/util/resourceHref';
import { siteUrl } from '@/util/url.server';

/** Blocks that more than one template carries, so their links cannot drift apart. */

export function HandbookButton() {
	return (
		<Text style={styles.text}>
			<Button
				href={`${siteUrl()}${resourceHref('/resources/virtual-coffee-handbook')}`}
				style={styles.button}
			>
				Read the handbook
			</Button>
		</Text>
	);
}

/** The button and the note that the link is single-use. */
export function SlackJoin({ inviteUrl }: { inviteUrl: string }) {
	return (
		<>
			<Text style={styles.text}>
				<Button href={inviteUrl} style={styles.button}>
					Join the Slack
				</Button>
			</Text>
			<Text style={styles.text}>
				This link is for you and works once, so please don&rsquo;t forward it.
				If it&rsquo;s expired by the time you get to it, reply to this email and
				we&rsquo;ll send another.
			</Text>
		</>
	);
}

/** The two weekly meetings, each a `/join-coffee?day=` link. */
export function CoffeeMeetingButtons() {
	return (
		<>
			<Text style={styles.text}>
				<Button
					href={`${siteUrl()}/join-coffee?day=tuesday`}
					style={styles.button}
				>
					Tuesdays at 9:00 AM Eastern
				</Button>
			</Text>
			<Text style={styles.text}>
				<Button
					href={`${siteUrl()}/join-coffee?day=thursday`}
					style={styles.button}
				>
					Thursdays at 12:00 PM Eastern (Noon)
				</Button>
			</Text>
		</>
	);
}
