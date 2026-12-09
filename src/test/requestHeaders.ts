/** A same-origin form post, which is what the public-form actions require. */
export const SAME_ORIGIN_HEADERS = {
	host: 'localhost:9000',
	origin: 'http://localhost:9000',
};

/**
 * What the mocked `next/headers` (`src/test/setup.ts`) hands to code that
 * calls `headers()`. A same-origin form post with no cookie, so
 * `getSession()` sees no signed-in user; a test that wants one sets `current`
 * to headers carrying a session cookie.
 */
export const requestHeaders = { current: new Headers(SAME_ORIGIN_HEADERS) };
