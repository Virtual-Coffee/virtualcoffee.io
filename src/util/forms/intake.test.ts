import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { z } from 'zod';

import { fieldErrors, formDataWith, staleFormState } from '@/test/forms';
import { redirectTo } from '@/test/next';
import { requestHeaders } from '@/test/requestHeaders';

import { intake } from './intake';

const schema = z.object({
	name: z.string().trim().min(1, 'Please tell us your name.').max(200),
	pronouns: z.string().trim().max(100).optional(),
});

const THANKS = '/join/thank-you';

const run = (formData: FormData) =>
	intake(formData, { schema, thanks: THANKS });

/** What `redirect()` threw. */
async function redirected(formData: FormData): Promise<unknown> {
	try {
		await run(formData);
	} catch (error) {
		return error;
	}
	throw new Error('expected a redirect');
}

describe('intake', () => {
	test('a bot is sent to the thank-you page and nothing is parsed', async () => {
		expect(
			await redirected(formDataWith({ name: '' }, { spam: true })),
		).toMatchObject(redirectTo(THANKS));
	});

	test('a stale token asks the person to submit again, with a fresh token', async () => {
		const result = await run(formDataWith({ name: 'Ada' }, { stale: true }));
		if (result.ok) throw new Error('expected a stale form');

		expect(result.state).toEqual(staleFormState());
	});

	test('a failing schema comes back as field errors', async () => {
		const result = await run(formDataWith({ name: '   ' }));
		if (result.ok) throw new Error('expected a validation failure');

		expect(result.state).toEqual(
			fieldErrors({ name: 'Please tell us your name.' }),
		);
	});

	test('a valid submission hands back the parsed data', async () => {
		const result = await run(
			formDataWith({ name: '  Ada  ', pronouns: '   ' }),
		);
		if (!result.ok) throw new Error('expected a pass');

		expect(result.data).toEqual({ name: 'Ada', pronouns: undefined });
	});

	describe('origin', () => {
		const valid = () => formDataWith({ name: 'Ada' });

		test.each([
			['no Origin', { host: 'localhost:9000' }],
			['another site', { host: 'localhost:9000', origin: 'https://evil.test' }],
			['an unparseable Origin', { host: 'localhost:9000', origin: 'null' }],
		])('%s is dropped like the honeypot', async (_label, headers) => {
			requestHeaders.current = new Headers(headers);

			expect(await redirected(valid())).toMatchObject(redirectTo(THANKS));
		});

		test.each([
			['a deploy preview', 'deploy-preview-1--vc.netlify.app'],
			['a dev tunnel', 'abc123.netlify.live'],
		])('the host the request arrived on is accepted: %s', async (_l, host) => {
			requestHeaders.current = new Headers({
				host,
				origin: `https://${host}`,
			});

			expect((await run(valid())).ok).toBe(true);
		});

		test('the forwarded host wins over the proxy host', async () => {
			requestHeaders.current = new Headers({
				host: 'internal:3000',
				'x-forwarded-host': 'virtualcoffee.io',
				origin: 'https://virtualcoffee.io',
			});

			expect((await run(valid())).ok).toBe(true);
		});

		describe('a tunnel origin forwarded to localhost', () => {
			const tunnelled = (tunnel: string | undefined) => {
				vi.stubEnv('NETLIFY_TUNNEL', tunnel);
				onTestFinished(() => {
					vi.unstubAllEnvs();
				});
				requestHeaders.current = new Headers({
					host: 'localhost:9000',
					'x-forwarded-host': 'localhost:9000',
					origin: 'https://abc123.netlify.live',
				});
			};

			test('is accepted under pnpm dev:tunnel', async () => {
				tunnelled('1');
				expect((await run(valid())).ok).toBe(true);
			});

			test('is dropped otherwise', async () => {
				tunnelled(undefined);
				expect(await redirected(valid())).toMatchObject(redirectTo(THANKS));
			});
		});

		test("the site's own URL is accepted when the host is rewritten", async () => {
			requestHeaders.current = new Headers({
				host: 'internal:3000',
				origin: 'https://virtualcoffee.io',
			});

			expect((await run(valid())).ok).toBe(true);
		});
	});
});
