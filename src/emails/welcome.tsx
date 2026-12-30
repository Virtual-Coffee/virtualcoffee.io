import { Text } from 'react-email';

import { firstName } from '@/lib/email/name';
import { styles } from '@/lib/email/styles';
import { defineEmail } from '@/lib/email/template';
import { HandbookButton, SlackJoin } from './parts';

export type WelcomeProps = { name: string; inviteUrl: string };

export function subject(): string {
	return 'Welcome to Virtual Coffee';
}

export function Content({ name, inviteUrl }: WelcomeProps) {
	return (
		<>
			<Text style={styles.text}>Hi {firstName(name)},</Text>
			<Text style={styles.text}>
				It was good to have you at Coffee. You&rsquo;re a member &mdash; the
				handbook is the best place to start:
			</Text>
			<HandbookButton />
			<Text style={styles.text}>
				And here&rsquo;s your invite to the Virtual Coffee Slack:
			</Text>
			<SlackJoin inviteUrl={inviteUrl} />
			<Text style={styles.text}>
				Welcome in,
				<br />~ Virtual Coffee Maintainer Team
			</Text>
		</>
	);
}

export const welcome = defineEmail<WelcomeProps>({
	subject,
	preview: 'You’re a member. The handbook and your Slack invite are inside.',
	Content,
	previewProps: {
		name: 'Ada Lovelace',
		inviteUrl: 'https://virtualcoffee.io/join-slack?code=example',
	},
});

export default welcome.Email;
