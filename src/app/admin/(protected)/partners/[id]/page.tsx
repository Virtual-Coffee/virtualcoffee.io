import Link from 'next/link';
import { notFound } from 'next/navigation';

import { isId } from '@/db/ids';
import { requirePermission, sessionCan } from '@/lib/access/adminAccess';
import {
	getPartner,
	partnerBalance,
	partnerLedger,
	redeemersFor,
} from '@/lib/partners/partners';
import { Breadcrumb, formatDateTime, ReadOnlyNotice } from '../../presentation';
import {
	AdjustQuotaForm,
	CopyLink,
	DisabledToggle,
	ResendWelcomeButton,
	RotateLinkButton,
} from '../partnerControls';
import {
	LEDGER_LABELS,
	PartnerStateBadge,
	partnerLinkUrl,
	WelcomeStatusBadge,
} from '../presentation';

export const metadata = {
	title: 'Partner · Admin',
	robots: { index: false, follow: false },
};

export default async function PartnerDetailPage({
	params,
}: {
	params: Promise<{ id: string }>;
}) {
	const session = await requirePermission('partners', 'read');

	// The link goes to another Section's screen; ask rather than assume.
	const canOpenApplications = sessionCan(session, 'waitlist', 'read');
	const canManage = sessionCan(session, 'partners', 'manage');

	const { id } = await params;
	if (!isId(id)) notFound();

	const partner = await getPartner(id);
	if (!partner) notFound();

	const [remaining, ledger, redeemers] = await Promise.all([
		partnerBalance(partner.id),
		partnerLedger(partner.id),
		redeemersFor(partner.id),
	]);

	return (
		<div className="container-fluid px-3 px-lg-4 py-4">
			<Breadcrumb
				parent={{ href: '/admin/partners', label: 'Partners' }}
				current={partner.name}
			/>

			<div className="d-flex flex-wrap align-items-center gap-2 mt-3 mb-1">
				<h1 className="h4 mb-0">{partner.name}</h1>
				<PartnerStateBadge disabledAt={partner.disabledAt} />
			</div>
			<div className="mb-4">
				<CopyLink url={partnerLinkUrl(partner.code)} revealable />
			</div>

			<div className="row g-4">
				<div className="col-lg-7">
					<h2 className="h6 text-body-secondary mb-3">Members who joined</h2>
					{redeemers.length === 0 ? (
						<p className="text-body-secondary">Nobody has used the link yet.</p>
					) : (
						<div className="table-responsive">
							<table className="table table-hover align-middle mb-0">
								<thead>
									<tr>
										<th scope="col">Name</th>
										<th scope="col">Email</th>
										<th scope="col">Joined</th>
										<th scope="col">Welcome email</th>
										<th scope="col">
											<span className="visually-hidden">Actions</span>
										</th>
									</tr>
								</thead>
								<tbody>
									{redeemers.map((row) => (
										<tr key={row.applicationId}>
											<td>
												{canOpenApplications ? (
													<Link href={`/admin/waitlist/${row.applicationId}`}>
														{row.name}
													</Link>
												) : (
													row.name
												)}
											</td>
											<td className="text-body-secondary">{row.email}</td>
											<td>{formatDateTime(row.redeemedAt)}</td>
											<td>
												<WelcomeStatusBadge status={row.welcome} />
											</td>
											<td className="text-end">
												{canManage && (
													<ResendWelcomeButton
														partnerId={partner.id}
														applicationId={row.applicationId}
														email={row.email}
													/>
												)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}

					<h2 className="h6 text-body-secondary mt-4 mb-3">Quota history</h2>
					<ol className="list-unstyled mb-0">
						{ledger.map((entry) => (
							<li key={entry.id} className="border-bottom py-2">
								<div className="d-flex justify-content-between gap-3">
									<span>{LEDGER_LABELS[entry.reason]}</span>
									<span
										className={
											entry.delta > 0 ? 'text-success' : 'text-body-secondary'
										}
									>
										{entry.delta > 0 ? `+${entry.delta}` : entry.delta}
									</span>
								</div>
								{entry.body && (
									<div className="text-body-secondary small">{entry.body}</div>
								)}
								<div className="text-body-secondary small">
									{formatDateTime(entry.createdAt)}
									{entry.actorName && ` · ${entry.actorName}`}
									{entry.applicationId && entry.redeemerName && (
										<>
											{' · '}
											{canOpenApplications ? (
												<Link href={`/admin/waitlist/${entry.applicationId}`}>
													{entry.redeemerName}
												</Link>
											) : (
												entry.redeemerName
											)}
										</>
									)}
								</div>
							</li>
						))}
					</ol>
				</div>

				<div className="col-lg-5">
					<div className="card mb-4">
						<div className="card-body">
							<h2 className="h6 text-body-secondary">Remaining quota</h2>
							<p className="display-6 mb-3">{remaining}</p>
							{canManage ? (
								<AdjustQuotaForm partnerId={partner.id} />
							) : (
								<ReadOnlyNotice />
							)}
						</div>
					</div>

					<div className="card">
						<div className="card-body">
							<h2 className="h6 text-body-secondary">Link</h2>
							<p className="small text-body-secondary">
								Rotating makes a new link and stops the current one. Disabling
								keeps the link and the quota but takes no applications.
							</p>
							{canManage ? (
								<div className="d-flex flex-wrap gap-2">
									<RotateLinkButton
										partnerId={partner.id}
										name={partner.name}
									/>
									<DisabledToggle
										partnerId={partner.id}
										name={partner.name}
										disabled={partner.disabledAt !== null}
									/>
								</div>
							) : (
								<ReadOnlyNotice />
							)}
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
