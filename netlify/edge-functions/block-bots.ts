import type { EdgeFunction } from '@netlify/edge-functions';
import { allowedUas, blockedUas } from '../../src/data/bots.ts';
import { classify } from '../../src/lib/deployContext.ts';
import {
	createBotPolicy,
	isMalformedUa,
	MALFORMED_UA_TOKEN,
} from '../../src/data/botMatcher.ts';
import { isNeverServedPath } from '../../src/data/neverServedPaths.ts';

// Read the deploy context from the context object, not
// `Netlify.env.get('CONTEXT')`: that is a build-scope variable and is
// undefined at the edge, which made this gate fail closed on every production
// request.

// Built once at module load rather than per request. The precedence rule
// (allowed wins) lives with the matcher so `botMatcher.test.ts` exercises the
// same function this runs.
const policy = createBotPolicy(allowedUas, blockedUas);

// Returning undefined bypasses the edge function, so there is nothing here to
// await.
const blockBots: EdgeFunction = (request, context) => {
	const { pathname } = new URL(request.url);

	// Answered here so Next doesn't render a no-store 404 for every probe.
	if (isNeverServedPath(pathname)) {
		return new Response('Not found\n', {
			status: 404,
			headers: {
				'content-type': 'text/plain; charset=utf-8',
				'cache-control': 'public, max-age=3600',
			},
		});
	}

	const ua = request.headers.get('user-agent') ?? '';

	let token: string;
	if (isMalformedUa(ua)) {
		token = MALFORMED_UA_TOKEN;
	} else {
		const decision = policy(ua);
		if (decision.verdict === 'allow') return;
		token = decision.token;
	}

	// Matching runs before the deploy gate so that local dev still reports what
	// production would refuse, just under a different tag.
	const onDeploy = classify(context.deploy.context) !== 'local';
	const enforce = onDeploy || Netlify.env.get('BLOCK_BOTS_LOCAL') === 'true';

	// One line per refusal. The list changes weekly and the gate above once
	// failed silently for weeks; this is the cheapest evidence the block works.
	// The UA goes last, quoted, because it is the one free-text field.
	const { method } = request;
	console.log(
		`[${enforce ? 'blocked' : 'dev bypass'}] ${token} ${method} ${pathname} ip=${context.ip} req=${context.requestId} ua=${JSON.stringify(ua)}`,
	);

	if (!enforce) return;

	return new Response(
		'Automated crawling of virtualcoffee.io is not permitted. See /robots.txt\n',
		{ status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } },
	);
};

export default blockBots;
