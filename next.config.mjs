import path from 'path';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import createMDX from '@next/mdx';
import { withSentryConfig } from '@sentry/nextjs/config';

const __filename = fileURLToPath(import.meta.url); // get the resolved path to the file
const __dirname = path.dirname(__filename);

/**
 * Reference a local MDX plugin by absolute path, with a hash of its contents
 * mixed into the options.
 *
 * Turbopack requires serializable loader options, so these plugins are passed
 * as path strings. That makes the cache key blind to the plugin's *contents*:
 * edit a plugin and Next reuses the previously compiled MDX. That silently
 * shipped stale `.sr-only` markup after the class was renamed to
 * `.visually-hidden`. Mixing in the hash makes any edit invalidate the cache.
 * Both plugins ignore unknown options.
 */
const localMdxPlugin = (relPath, options = {}) => {
	const absPath = path.join(__dirname, relPath);
	const pluginVersion = createHash('sha1')
		.update(readFileSync(absPath))
		.digest('hex')
		.slice(0, 8);
	return [absPath, { ...options, pluginVersion }];
};

// `netlify dev --live` serves the site from a per-developer tunnel host but
// proxies to :9000, and sets `x-forwarded-host` to that local port. Next's
// Server Action CSRF check compares `origin` to the forwarded host and aborts
// on the mismatch, and its dev-resource guard blocks the tunnel the same way.
// The subdomain differs per developer (`--live=<name>`), so allow the zone
// rather than one host. `*` matches exactly one DNS label, so `*.netlify.live`
// is the only pattern that matches `<sub>--<site>.netlify.live`.
//
// The CLI sets NETLIFY_DEV for both plain `netlify dev` and `--live`, and
// nothing tells the framework which one it is under, so `pnpm dev:tunnel`
// sets NETLIFY_TUNNEL=1 itself. Both lists are empty everywhere else,
// including every deployed environment.
const isTunnel = process.env.NETLIFY_TUNNEL === '1';
const devTunnelOrigins = isTunnel ? ['*.netlify.live'] : [];

/** @type {import('next').NextConfig} */
const nextConfig = {
	// Load Sentry once from node_modules instead of bundling ~1.4 MB into every
	// route (twice on routes with both RSC and SSR layers), which each cold
	// instance re-evaluated per route. Turbopack externalizes only these three;
	// @sentry/node and friends follow @sentry/nextjs, and @sentry/server-utils
	// is meant to stay bundled.
	serverExternalPackages: [
		'@sentry/nextjs',
		'@sentry/core',
		'@sentry/conventions',
	],
	// `netlify dev` routes every request through the block-bots edge function
	// (netlify.toml declares it on /*), and the local Deno runtime gunzips the
	// upstream body while passing Next's `content-encoding: gzip` header through
	// untouched — the browser then fails with ERR_CONTENT_DECODING_FAILED. Netlify's
	// CDN compresses in production, so let the proxy own compression locally.
	// NETLIFY_DEV is set by the CLI for the process it spawns.
	compress: process.env.NETLIFY_DEV !== 'true',
	// A literal href that matches no route is a type error. Hrefs under
	// /resources go through resourceHref(), as that route's catch-all types
	// as `/resources/${string}`.
	typedRoutes: true,
	sassOptions: {
		// Bootstrap 5.3's own Sass triggers if-function and global-builtin
		// deprecations on Dart Sass 1.10x. Silence warnings coming from
		// dependencies only, so warnings in src/styles/ still surface.
		quietDeps: true,
		silenceDeprecations: [
			'abs-percent',
			'color-functions',
			'color-module-compat',
			'import',
		],
	},
	pageExtensions: ['js', 'jsx', 'ts', 'tsx'],
	// Next 16 streams React's dev-only debug info (owner stacks, component
	// origins) to the browser over the `/_next/hmr` websocket, keyed by request
	// id, and the client router *blocks* the Flight decode until those chunks
	// arrive. Behind `netlify dev --live` the socket connects and the server
	// sends every chunk, but they never reach the browser, so every client-side
	// navigation suspends forever: the RSC response is a clean 200, nothing
	// throws, nothing is logged, and the page simply never changes. Off under
	// the tunnel only; the cost is richer dev stack traces and nothing else.
	experimental: {
		reactDebugChannel: !isTunnel,
		// Netlify's handler isn't minimal mode, so the default preload of every route blocks each cold start's first request by ~3s.
		preloadEntriesOnStart: false,
		serverActions: {
			allowedOrigins: devTunnelOrigins,
			// Next's default is 1MB; the CoC form's 4MiB attachment
			// (MAX_ATTACHMENT_BYTES) plus multipart overhead needs more. Netlify
			// buffers function requests at 6MB, so nothing higher would arrive anyway.
			bodySizeLimit: '5mb',
		},
	},
	allowedDevOrigins: devTunnelOrigins,
	// Unmatched paths render /404, which the CDN caches; Next's own 404 path is no-store.
	async rewrites() {
		return {
			fallback: [{ source: '/:path((?!_next/).*)', destination: '/404' }],
		};
	},
	// Sentry's `environment` tag is the Netlify deploy context (production,
	// deploy-preview, branch-deploy). Inlined here so the browser bundle sees
	// the same value as the server; CONTEXT is unset outside Netlify.
	env: {
		NEXT_PUBLIC_SENTRY_ENVIRONMENT: process.env.CONTEXT ?? 'development',
		// Netlify sets these at build only, so the running function sees them as
		// undefined and `siteUrl()`, `isLive()` and the admin guards would read a
		// deploy as a local checkout. Inlined into `process.env.X` reads.
		...(process.env.CONTEXT && { CONTEXT: process.env.CONTEXT }),
		...(process.env.DEPLOY_PRIME_URL && {
			DEPLOY_PRIME_URL: process.env.DEPLOY_PRIME_URL,
		}),
	},
};

const withMDX = createMDX({
	// Plugins are referenced by path/name string so the options stay
	// serializable, which Turbopack requires. Plugins that need function
	// options live in src/mdx-plugins/. Local paths must be absolute: the
	// loader resolves relative paths from each MDX file's directory.
	options: {
		remarkPlugins: [
			localMdxPlugin('src/mdx-plugins/remark-toc.mjs', {
				tight: true,
				parents: ['root', 'mdxJsxFlowElement'],
				maxDepth: 3,
			}),
			'remark-frontmatter',
			localMdxPlugin('src/mdx-plugins/remark-unwrap-jsx-paragraph.mjs'),
		],
		rehypePlugins: [
			'rehype-slug',
			localMdxPlugin('src/mdx-plugins/rehype-heading-anchors.mjs'),
			'rehype-highlight',
		],
	},
});

// Outermost so Sentry sees the final config. Source maps upload after the
// Turbopack build (`runAfterProductionCompile`) and only when
// SENTRY_AUTH_TOKEN is set, which is Netlify's build env and nowhere else;
// the generated maps are deleted from .next afterwards. `tunnelRoute` adds a
// rewrite so browser events go through the site instead of straight to
// sentry.io, the same reasoning as the Plausible proxy in netlify.toml.
export default withSentryConfig(withMDX(nextConfig), {
	org: 'virtual-coffee-nw',
	project: 'virtualcoffee-io',
	authToken: process.env.SENTRY_AUTH_TOKEN,
	tunnelRoute: '/monitoring',
	// Marks our bundles so thirdPartyErrorFilterIntegration in
	// src/instrumentation-client.ts can tell our frames from injected ones.
	// Must match its `filterKeys`.
	applicationKey: 'virtualcoffee-io',
	widenClientFileUpload: true,
	silent: !process.env.CI,
	// The build plugin's own error and performance reporting to Sentry's org;
	// off to match the privacy baseline (docs/adr/0015).
	telemetry: false,
	release: {
		// The plugin's default, made explicit, plus a guard for a clone that
		// lacks the previous release's commit: fall back to the last 10 commits
		// instead of failing the upload step.
		setCommits: { auto: true, ignoreMissing: true },
		// Registers each Netlify deploy against the release so the Releases page
		// shows which environments have it. Only runs with the upload, so never
		// locally.
		deploy: {
			env: process.env.CONTEXT ?? 'development',
			url: process.env.DEPLOY_PRIME_URL,
		},
	},
});
