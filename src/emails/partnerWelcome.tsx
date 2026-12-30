import { Link, Text } from 'react-email';

import { firstName } from '@/lib/email/name';
import { styles } from '@/lib/email/styles';
import { defineEmail } from '@/lib/email/template';
import { CoffeeMeetingTimes, HandbookButton, SlackJoin } from './parts';

export type PartnerWelcomeProps = { name: string; inviteUrl: string };

export function subject(): string {
	return 'Welcome to Virtual Coffee';
}

export function Content({ name, inviteUrl }: PartnerWelcomeProps) {
	return (
		<>
			<Text style={styles.text}>Hi {firstName(name)},</Text>
			<Text style={styles.text}>
				Welcome to Virtual Coffee! You joined through OSWeave, so you&rsquo;re a
				member already &mdash; there&rsquo;s no waitlist and no first Coffee to
				attend before you get in. The handbook is the best place to start:
			</Text>
			<HandbookButton />
			<Text style={styles.text}>
				Here&rsquo;s your invite to the Virtual Coffee Slack:
			</Text>
			<SlackJoin inviteUrl={inviteUrl} />
			<Text style={styles.text}>
				Already in Virtual Coffee&rsquo;s Slack? Skip the button.
			</Text>
			<Text style={styles.text}>
				We meet on Zoom twice a week for an hour, and you&rsquo;re welcome at
				either:
			</Text>
			<CoffeeMeetingTimes />
			<Text style={styles.text}>
				We&rsquo;ll post the link to join in the #vc-events channel on Slack 10
				minutes before each one starts.
			</Text>
			<Text style={styles.text}>
				Please direct any questions you have to{' '}
				<Link href="mailto:hello@virtualcoffee.io">hello@virtualcoffee.io</Link>
				.
			</Text>
			<Text style={styles.text}>
				Welcome in,
				<br />~ Virtual Coffee Maintainer Team
			</Text>
		</>
	);
}

export const partnerWelcome = defineEmail<PartnerWelcomeProps>({
	subject,
	preview:
		'You’re a member. The handbook, your Slack invite and our meeting times are inside.',
	Content,
	previewProps: {
		name: 'Ada Lovelace',
		inviteUrl: 'https://virtualcoffee.io/join-slack?code=example',
	},
});

export default partnerWelcome.Email;
