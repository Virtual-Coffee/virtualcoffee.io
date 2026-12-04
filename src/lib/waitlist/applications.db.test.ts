import { describe, expect, test } from 'vitest';

import { insertApplication, insertPartner } from '@/test/db/fixtures';

import { listApplications, type ListFilters } from './applications';
import { ARCHIVE_STATUSES, QUEUE_STATUSES } from './applicationStatuses';

const byName: ListFilters = {
	page: 0,
	pageSize: 50,
	sort: 'name',
	direction: 'asc',
};

async function names(filters: ListFilters) {
	const { rows } = await listApplications(filters);
	return rows.map((row) => row.name);
}

describe('listApplications ordering', () => {
	test('the queue puts invited applications first, whatever the sort', async () => {
		await insertApplication({ name: 'Ada' });
		await insertApplication({ name: 'Zed', isPriority: true });
		await insertApplication({ name: 'Mia' });

		await expect(
			names({ ...byName, statuses: QUEUE_STATUSES, priorityFirst: true }),
		).resolves.toEqual(['Zed', 'Ada', 'Mia']);
	});

	test('the archive is sorted by the column alone', async () => {
		await insertApplication({ name: 'Ada', status: 'declined' });
		await insertApplication({
			name: 'Zed',
			status: 'member',
			isPriority: true,
		});
		await insertApplication({ name: 'Mia', status: 'withdrawn' });

		await expect(
			names({ ...byName, statuses: ARCHIVE_STATUSES }),
		).resolves.toEqual(['Ada', 'Mia', 'Zed']);
	});
});

describe('listApplications partner label', () => {
	test('a Partner Link application carries its partner’s name, others null', async () => {
		const stsd = await insertPartner({ name: 'STSD' });
		await insertApplication({
			name: 'Ada',
			source: 'partner_invite',
			partnerId: stsd.id,
		});
		await insertApplication({ name: 'Mia' });

		const { rows } = await listApplications(byName);
		expect(rows.map((row) => [row.name, row.partnerName])).toEqual([
			['Ada', 'STSD'],
			['Mia', null],
		]);

		await expect(
			names({ ...byName, source: 'partner_invite' }),
		).resolves.toEqual(['Ada']);
	});
});

describe('listApplications search', () => {
	test.each([
		['dev_user', ['dev_user']],
		['%', []],
		['\\', ['back\\slash']],
	])('%j is matched literally, not as a pattern', async (search, expected) => {
		await insertApplication({
			name: 'dev_user',
			email: 'dev_user@example.test',
		});
		await insertApplication({
			name: 'devXuser',
			email: 'devxuser@example.test',
		});
		await insertApplication({
			name: 'back\\slash',
			email: 'back@example.test',
		});

		await expect(names({ ...byName, search })).resolves.toEqual(expected);
	});
});
