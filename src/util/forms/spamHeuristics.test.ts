import { describe, expect, test } from 'vitest';

import { parseInteractions, suspectSpam } from './spamHeuristics';

const GOOD_EMAIL = 'jane@example.com';
const GOOD_NAME = 'Jane Doe';
const TYPED = 12;

describe('suspectSpam', () => {
	test.each([['HXtBTQgRAfwqQQPyStQoKS'], ['yvsNBVqaraOujSzZ']])(
		'flags the random name %s',
		(name) => {
			expect(suspectSpam({ name, email: GOOD_EMAIL, interaction: TYPED })).toBe(
				'name',
			);
		},
	);

	test.each([
		['Jane Doe'],
		['Ana'],
		['José'],
		['Mary-Jane'],
		['McDonald'],
		['DeShawn'],
		['Bartholomew'],
		['María José García'],
		['Ng'],
	])('does not flag the name %s', (name) => {
		expect(
			suspectSpam({ name, email: GOOD_EMAIL, interaction: TYPED }),
		).toBeNull();
	});

	test.each([
		['xx.x.xx.xxx.xx.x.x42@gmail.com'],
		// Segment rule: three segments, two of them at most two characters.
		['a.b.c@example.com'],
	])('flags the dotted email %s', (email) => {
		expect(suspectSpam({ name: GOOD_NAME, email, interaction: TYPED })).toBe(
			'email',
		);
	});

	test.each([
		['first.last@example.com'],
		['a.b@example.com'],
		['jane@example.com'],
	])('does not flag the email %s', (email) => {
		expect(
			suspectSpam({ name: GOOD_NAME, email, interaction: TYPED }),
		).toBeNull();
	});

	// Known false positive: initials only, so every segment is short. The rule
	// is left alone because the caller quarantines a match instead of dropping it.
	test('flags initials-only addresses such as j.r.r@example.com', () => {
		expect(
			suspectSpam({
				name: GOOD_NAME,
				email: 'j.r.r@example.com',
				interaction: TYPED,
			}),
		).toBe('email');
	});

	test('checks the name, then the email, then interaction', () => {
		const dotted = 'xx.x.xx.xxx.xx.x.x42@gmail.com';
		expect(
			suspectSpam({
				name: 'HXtBTQgRAfwqQQPyStQoKS',
				email: dotted,
				interaction: 0,
			}),
		).toBe('name');
		expect(
			suspectSpam({ name: GOOD_NAME, email: dotted, interaction: 0 }),
		).toBe('email');
	});

	test('flags a submission with no interaction at all', () => {
		expect(
			suspectSpam({ name: GOOD_NAME, email: GOOD_EMAIL, interaction: 0 }),
		).toBe('interaction');
	});

	test('passes a submission with interaction evidence', () => {
		expect(
			suspectSpam({ name: GOOD_NAME, email: GOOD_EMAIL, interaction: 1 }),
		).toBeNull();
	});
});

describe('parseInteractions', () => {
	test('totals the three counts', () => {
		expect(parseInteractions('10,2,1')).toBe(13);
	});

	test.each([
		['all zero', '0,0,0'],
		['missing', undefined],
		['empty', ''],
		['too few parts', '1,2'],
		['too many parts', '0,0,0,4'],
		['not numbers', 'a,b,c'],
		['negative', '-1,0,0'],
	])('%s counts as none', (_label, raw) => {
		expect(parseInteractions(raw)).toBe(0);
	});
});
