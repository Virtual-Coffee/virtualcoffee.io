import { requirePermission } from '@/lib/access/adminAccess';

export const metadata = {
	title: 'Partners · Admin',
	robots: { index: false, follow: false },
};

// Placeholder: the partner list and its actions replace this.
export default async function PartnersPage() {
	await requirePermission('partners', 'read');

	return (
		<div className="container-fluid px-3 px-lg-4 py-4">
			<h1 className="h4 mb-1">Partners</h1>
		</div>
	);
}
