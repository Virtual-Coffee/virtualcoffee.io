// Dead links that members' GitHub profiles still list. The GitHub sync in
// src/data/members/index.ts drops a synced value that matches one here, so a
// link removed from a member file doesn't come back from their profile. A
// member who updates their GitHub profile gets the new value; their entry
// here can then be deleted.
//
// Keyed by the member file's `github` value. `website` is GitHub's
// `websiteUrl`, shown as the member's main link when their file sets no
// `mainUrl`.
const brokenLinks: Record<string, { twitter?: string; website?: string }> = {
	'01001101CK': { website: 'https://yufa-li.com/' },
	aliaquintero: { website: 'aliaquintero.com' },
	anshumanSathua: { twitter: 'i_m_anshu_' },
	carmenkolohe: { twitter: 'carmenkolohe' },
	CassidyMountjoy: { twitter: 'CptnMountjoy', website: 'cassidymountjoy.com' },
	damonholden: { website: 'damonholden.com' },
	IntelliJinceTech: { website: 'https://www.christopherjin.com' },
	iotalex: { website: 'www.iotalex.com' },
	jamescurran: { website: 'www.honestillusion.com' },
	rmirville: { twitter: 'rainalldaylong' },
	SuperRoach: { website: 'brettjamesonline.com' },
	tamsauce: { twitter: 'tamsaucce', website: 'tamsauce.com' },
	TarynMcMillan: { website: 'tarynmcmillan.com' },
};

export default brokenLinks;
