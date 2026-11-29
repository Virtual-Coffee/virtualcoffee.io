import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { render } from 'react-email';
import { z } from 'zod';

import { renderEmail, type EmailTemplate } from '@/lib/email/render';
import coffeeInviteDefault, { coffeeInvite } from './coffeeInvite';
import partnerWelcomeDefault, { partnerWelcome } from './partnerWelcome';
import slackInviteDefault, { slackInvite } from './slackInvite';
import volunteerAccrualDefault, { volunteerAccrual } from './volunteerAccrual';
import volunteerGrantDefault, { volunteerGrant } from './volunteerGrant';
import volunteerInviteDefault, { volunteerInvite } from './volunteerInvite';
import welcomeDefault, { welcome } from './welcome';

const URL = 'https://virtualcoffee.io/join?invite=abc';

/**
 * The wordmark and every link back to the site follow `siteUrl()`, so a
 * shell with Netlify's variables in it must not tilt these against the
 * hardcoded production URL the assertions below expect.
 */
beforeEach(() => {
	vi.stubEnv('URL', undefined);
	vi.stubEnv('CONTEXT', undefined);
	vi.stubEnv('DEPLOY_PRIME_URL', undefined);
});
afterEach(() => vi.unstubAllEnvs());

type Case<P extends object> = [
	string,
	EmailTemplate<P>,
	P,
	string,
	string | null,
];

/**
 * A maintainer signs off on the Content in the confirmation dialog, so the
 * checks are about what must be in the rendered message, not its wording.
 * The plain-text part is derived from the same tree as the HTML.
 */
const templates = [
	['coffeeInvite', coffeeInvite, {}, 'Hello there! 👋\n', null],
	[
		'welcome',
		welcome,
		{ name: 'Ada Lovelace', inviteUrl: URL },
		'Hi Ada,\n',
		URL,
	],
	[
		'partnerWelcome',
		partnerWelcome,
		{ name: 'Ada Lovelace', partnerName: 'STSD', inviteUrl: URL },
		'Hi Ada,\n',
		URL,
	],
	[
		'volunteerInvite',
		volunteerInvite,
		{ inviterName: 'Grace', inviteeName: 'Ada Lovelace', claimUrl: URL },
		'Hi Ada,\n',
		URL,
	],
	[
		'volunteerGrant',
		volunteerGrant,
		{ name: 'Ada Lovelace', balance: 2, invitesUrl: URL },
		'Hi Ada,\n',
		URL,
	],
	[
		'volunteerAccrual',
		volunteerAccrual,
		{ name: 'Ada Lovelace', balance: 3, invitesUrl: URL },
		'Hi Ada,\n',
		URL,
	],
	[
		'slackInvite',
		slackInvite,
		{ name: 'Ada Lovelace', inviteUrl: URL },
		'Hi Ada,\n',
		URL,
	],
] as unknown as Case<never>[];

describe.each(templates)('%s', (_name, template, props, greeting, link) => {
	test('has a subject, greets, signs off as the maintainers, and is a full document', async () => {
		await expect(renderEmail(template, props)).resolves.toEqual(
			expect.schemaMatching(
				z.object({
					subject: z.string().min(1),
					text: z
						.string()
						.startsWith(greeting)
						.includes('\n~ Virtual Coffee Maintainer Team\n'),
					html: z
						.string()
						.startsWith('<!DOCTYPE html')
						.includes(
							'src="https://virtualcoffee.io/assets/images/email/wordmark@2x.png"',
						)
						.includes('alt="Virtual Coffee"'),
				}),
			),
		);
	});

	if (link) {
		test('carries the link it was given as an href and in the text', async () => {
			await expect(renderEmail(template, props)).resolves.toEqual(
				expect.schemaMatching(
					z.object({
						html: z.string().includes(`href="${link}"`),
						text: z.string().includes(link),
					}),
				),
			);
		});
	}
});

/**
 * `pnpm email:dev` renders each file's default export and reads `PreviewProps`
 * off it, so a file that forgets to export its `Email` disappears from the
 * preview server with nothing else to notice.
 */
describe('the preview server', () => {
	test.each([
		['coffeeInvite', coffeeInviteDefault, coffeeInvite.Email],
		['partnerWelcome', partnerWelcomeDefault, partnerWelcome.Email],
		['slackInvite', slackInviteDefault, slackInvite.Email],
		['volunteerAccrual', volunteerAccrualDefault, volunteerAccrual.Email],
		['volunteerGrant', volunteerGrantDefault, volunteerGrant.Email],
		['volunteerInvite', volunteerInviteDefault, volunteerInvite.Email],
		['welcome', welcomeDefault, welcome.Email],
	])(
		'%s default-exports its Email, with props to preview it with',
		(_name, exported, Email) => {
			expect(exported).toBe(Email);
			expect(exported).toHaveProperty('PreviewProps');
		},
	);
});

describe('Content', () => {
	test('is the body without the shell, so a dialog can render it inline', async () => {
		const element = <welcome.Content name="Ada Lovelace" inviteUrl={URL} />;
		await expect(render(element)).resolves.toEqual(
			expect.schemaMatching(
				z
					.string()
					.refine((html) => !html.includes('<html'))
					.refine((html) => !html.includes('alt="Virtual Coffee"')),
			),
		);
		await expect(render(element, { plainText: true })).resolves.toEqual(
			expect.schemaMatching(z.string().startsWith('Hi Ada,')),
		);
	});
});

describe('coffeeInvite', () => {
	test('links both meetings and the maintainers address', async () => {
		await expect(renderEmail(coffeeInvite, {})).resolves.toEqual(
			expect.schemaMatching(
				z.object({
					html: z
						.string()
						.includes('href="https://virtualcoffee.io/join-coffee?day=tuesday"')
						.includes(
							'href="https://virtualcoffee.io/join-coffee?day=thursday"',
						)
						.includes('href="mailto:hello@virtualcoffee.io"'),
					text: z
						.string()
						.includes('https://virtualcoffee.io/join-coffee?day=tuesday')
						.includes('https://virtualcoffee.io/join-coffee?day=thursday')
						.includes('hello@virtualcoffee.io'),
				}),
			),
		);
	});
});

describe('welcome', () => {
	test('points at the handbook as well as the Slack invite', async () => {
		await expect(
			renderEmail(welcome, { name: 'Ada', inviteUrl: URL }),
		).resolves.toEqual(
			expect.schemaMatching(
				z.object({
					html: z
						.string()
						.includes(
							'href="https://virtualcoffee.io/resources/virtual-coffee-handbook"',
						),
					text: z
						.string()
						.includes(
							'https://virtualcoffee.io/resources/virtual-coffee-handbook',
						),
				}),
			),
		);
	});
});

describe('partnerWelcome', () => {
	test('names the partner and carries the handbook, the Slack skip line and both meetings', async () => {
		await expect(
			renderEmail(partnerWelcome, {
				name: 'Ada',
				partnerName: 'STSD',
				inviteUrl: URL,
			}),
		).resolves.toEqual(
			expect.schemaMatching(
				z.object({
					html: z
						.string()
						.includes(
							'href="https://virtualcoffee.io/resources/virtual-coffee-handbook"',
						)
						.includes('href="https://virtualcoffee.io/join-coffee?day=tuesday"')
						.includes(
							'href="https://virtualcoffee.io/join-coffee?day=thursday"',
						),
					text: z
						.string()
						.includes('joined through STSD')
						.includes('Already in Virtual Coffee’s Slack? Skip the button.'),
				}),
			),
		);
	});
});

describe('names', () => {
	test('a blank name becomes "there" rather than "Hi ,"', async () => {
		const { text } = await renderEmail(welcome, {
			name: '   ',
			inviteUrl: URL,
		});
		expect(text).toEqual(
			expect.schemaMatching(z.string().startsWith('Hi there,')),
		);
	});

	test('the inviter is named in the subject and body', async () => {
		const { subject, text } = await renderEmail(volunteerInvite, {
			inviterName: 'Grace Hopper',
			inviteeName: 'Ada',
			claimUrl: URL,
		});
		expect(subject).toBe('Grace Hopper invited you to Virtual Coffee');
		expect(text).toContain('Grace Hopper gets the invite back');
	});
});

describe('plurals', () => {
	const grant = (balance: number) =>
		renderEmail(volunteerGrant, { name: 'Ada', balance, invitesUrl: URL });
	const accrual = (balance: number) =>
		renderEmail(volunteerAccrual, { name: 'Ada', balance, invitesUrl: URL });

	test('one invite, two invites', async () => {
		expect((await grant(1)).text).toContain('You have 1 invite to give out');
		expect((await grant(2)).text).toContain('You have 2 invites to give out');
		expect((await accrual(1)).subject).toBe('You have 1 Virtual Coffee invite');
		expect((await accrual(4)).subject).toBe(
			'You have 4 Virtual Coffee invites',
		);
	});
});
