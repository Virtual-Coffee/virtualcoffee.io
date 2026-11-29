import { isNull } from 'drizzle-orm';

import { partner } from '@/db';
import { countRows } from '@/lib/admin/pagedList';

/**
 * Partners and their quota. Every write to `partner` and
 * `partner_quota_ledger` comes through here (the docs/adr/0011 pattern).
 */

/** How many Partner Links are switched on. */
export async function activePartnerCount(): Promise<number> {
	return countRows(partner, isNull(partner.disabledAt));
}
