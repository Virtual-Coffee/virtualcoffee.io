import Link from 'next/link';

import { requirePermission, sessionCan } from '@/lib/access/adminAccess';
import { listPartners } from '@/lib/partners/partners';
import { CopyLink, CreatePartnerForm } from './partnerControls';
import { PartnerStateBadge, partnerLinkUrl } from './presentation';

export const metadata = {
	title: 'Partners · Admin',
	robots: { index: false, follow: false },
};

export default async function PartnersPage() {
	const session = await requirePermission('partners', 'read');
	// The actions re-check; this only spares a read-only viewer a form that
	// would fail on submit.
	const canManage = sessionCan(session, 'partners', 'manage');

	const partners = await listPartners();

	return (
		<div className="container-fluid px-3 px-lg-4 py-4">
			<h1 className="h4 mb-1">Partners</h1>
			<p className="text-body-secondary">
				Each partner has a link that lets people join without a waitlist or
				approval, up to the quota it has left.
			</p>

			<div className="row g-4 mt-0">
				<div className={canManage ? 'col-lg-8' : 'col-12'}>
					{partners.length === 0 ? (
						<div className="text-center py-5">
							<p className="h5">No partners yet</p>
							<p className="text-body-secondary mb-0">
								Create one to get a link to share.
							</p>
						</div>
					) : (
						<div className="table-responsive">
							<table className="table table-hover align-middle mb-0">
								<thead>
									<tr>
										<th scope="col">Partner</th>
										<th scope="col">Program</th>
										<th scope="col" className="text-end">
											Remaining
										</th>
										<th scope="col" className="text-end">
											Redeemed
										</th>
										<th scope="col">State</th>
										<th scope="col">Link</th>
									</tr>
								</thead>
								<tbody>
									{partners.map((row) => (
										<tr key={row.id}>
											<td>
												<Link href={`/admin/partners/${row.id}`}>
													{row.name}
												</Link>
											</td>
											<td>{row.program}</td>
											<td className="text-end">{row.remaining}</td>
											<td className="text-end">{row.redeemedCount}</td>
											<td>
												<PartnerStateBadge disabledAt={row.disabledAt} />
											</td>
											<td>
												<CopyLink url={partnerLinkUrl(row.code)} />
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</div>

				{canManage && (
					<div className="col-lg-4">
						<CreatePartnerForm />
					</div>
				)}
			</div>
		</div>
	);
}
