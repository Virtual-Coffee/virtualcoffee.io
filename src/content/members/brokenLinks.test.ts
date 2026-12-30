import { expect, test } from 'vitest';
import * as core from '@/data/members/core';
import * as members from '@/data/members/members';
import brokenLinks from './brokenLinks';

test("every broken-links entry is keyed by a member file's github value", () => {
	const githubs = [...Object.values(core), ...Object.values(members)].map(
		(member) => member.github,
	);

	expect(githubs).toEqual(expect.arrayContaining(Object.keys(brokenLinks)));
});
