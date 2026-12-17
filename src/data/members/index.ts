import type { MemberList } from '@/content/members/types';
import teamsData from '@/content/members/teams';
import brokenLinks from '@/content/members/brokenLinks';
import { defineSource } from '@/data/source';
import { githubGraphql, isGraphqlResponseError } from '@/lib/github/graphql';
import { sanitizeHtml } from '@/util/sanitizeCmsData';
import { parseMarkdown } from '@/util/markdown.server';
import type {
	FixedUpUser,
	MemberObject,
	GithubSearchUser,
	GithubSearchUserLookup,
	TeamName,
	TeamsDict,
	FixedUpUserAccount,
} from '@/content/members/types';
import * as coreMembers from './core';
import * as membersMembers from './members';

export interface MembersResponse {
	core: MemberList;
	members: MemberList;
}

function nonNullable<T>(value: T): value is NonNullable<T> {
	return value !== null && value !== undefined;
}

async function loadMockMemberData(
	data: MemberObject[],
): Promise<GithubSearchUserLookup> {
	const { default: mockMemberData } = await import('@/data/mocks/memberData');
	return (await mockMemberData(data)) as GithubSearchUserLookup;
}

// `https://www.example.com/` and `example.com` are the same link.
const bareLink = (link?: string) =>
	link
		?.toLowerCase()
		.replace(/^(https?:\/\/)?(www\.)?/, '')
		.replace(/\/$/, '');

function dropBrokenLinks(
	github: string,
	user: GithubSearchUser,
): GithubSearchUser {
	const broken = brokenLinks[github];

	if (!broken) {
		return { ...user };
	}

	return {
		...user,
		twitterUsername:
			broken.twitter &&
			user.twitterUsername?.toLowerCase() === broken.twitter.toLowerCase()
				? undefined
				: user.twitterUsername,
		websiteUrl:
			broken.website && bareLink(user.websiteUrl) === bareLink(broken.website)
				? undefined
				: user.websiteUrl,
	};
}

export async function fetchMemberGithubData(
	data: MemberObject[],
): Promise<GithubSearchUserLookup> {
	console.log('Fetching member data...');

	// `configured` in the source below guarantees the token.
	const graphql = githubGraphql(process.env.GITHUB_TOKEN!);

	const githubData: GithubSearchUserLookup = {};
	const missing: string[] = [];

	// One `user(login:)` lookup per member, aliased, rather than one
	// `search(type: USER)` per batch: GitHub's user search index omits accounts
	// whose owner has made their activity private, so search silently loses
	// real members. Direct lookups resolve them, and cost one rate-limit point
	// per request no matter how many members are in it.
	const chunk = 100;

	for (let i = 0; i < data.length; i += chunk) {
		const batch = data.slice(i, i + chunk);

		// A GraphQL alias has to be a valid name, and a GitHub login may start
		// with a digit or contain a hyphen, so alias by position and read the
		// results back the same way.
		const query = /* GraphQL */ `
			query {
				${batch
					.map(
						(member, index) =>
							`u${index}: user(login: ${JSON.stringify(member.github)}) { ...memberFields }`,
					)
					.join('\n\t\t\t\t\t')}
			}

			fragment memberFields on User {
				login
				id
				url
				avatarUrl
				name
				company
				location
				isHireable
				bio
				bioHTML
				twitterUsername
				websiteUrl
			}
		`;

		let response: Record<string, GithubSearchUser | null>;

		try {
			response = await graphql<Record<string, GithubSearchUser | null>>(query);
		} catch (error) {
			// A member who has since deleted their GitHub account resolves to null
			// with a NOT_FOUND error alongside everybody else's data. That is
			// ordinary drift in a hand-maintained list, not a failed request, so
			// keep the partial data. Any other error, and transport or auth
			// failures, rethrow for the source to fall back.
			if (
				isGraphqlResponseError(error) &&
				error.errors.every((e) => e.type === 'NOT_FOUND')
			) {
				response = error.data as Record<string, GithubSearchUser | null>;
			} else {
				throw error;
			}
		}

		batch.forEach((member, index) => {
			const user = response[`u${index}`];

			if (user) {
				githubData[user.login.toLowerCase()] = dropBrokenLinks(
					member.github,
					user,
				);
			} else {
				missing.push(member.github);
			}
		});
	}

	if (data.length > 0 && Object.keys(githubData).length === 0) {
		// A response shaped like a success that resolved nobody is far more
		// likely a broken query than every member deleting their account at
		// once. Fall back rather than ship an empty members page.
		throw new Error('GitHub resolved none of the members');
	}

	if (missing.length > 0) {
		console.warn(
			`No GitHub account for ${missing.length} member(s), so they will not appear on the members page: ${missing.join(', ')}`,
		);
	}

	return githubData;
}

function loadDirectory(
	memberList: Record<string, MemberObject>,
): MemberObject[] {
	const list = Object.keys(memberList).map((key) => memberList[key]);

	return list.sort(function (a, b) {
		const nameA = a.github.toLowerCase(); // ignore upper and lowercase
		const nameB = b.github.toLowerCase(); // ignore upper and lowercase
		if (nameA < nameB) {
			return -1;
		}
		if (nameA > nameB) {
			return 1;
		}

		// names must be equal
		return 0;
	});
}

// const allTeamNames = teamsData.map((team) => team.name) as const;

async function loadUserData(
	lookup: (data: MemberObject[]) => Promise<GithubSearchUserLookup>,
): Promise<MembersResponse> {
	const core = loadDirectory(coreMembers);
	const members = loadDirectory(membersMembers);

	const teamsDict = {} as TeamsDict;

	const teamNames = Object.keys(teamsData) as TeamName[];

	teamNames.forEach((teamName) => {
		teamsData[teamName].forEach((member) => {
			const lcMember = member.toLowerCase();
			if (teamsDict[lcMember]) {
				teamsDict[lcMember].push(teamName);
			} else {
				teamsDict[lcMember] = [teamName];
			}
		});
	});

	const githubData = await lookup([...core, ...members]);

	const fixupData = async (data: MemberObject) => {
		const github = githubData[data.github.toLowerCase()];

		if (!github) {
			return null;
		}

		const returnObject: FixedUpUser = {
			...data,
			accounts: [],
		};

		returnObject.avatarUrl = github.avatarUrl;

		returnObject.teams = teamsDict[data.github.toLowerCase()] || [];

		if (!returnObject.name) {
			returnObject.name = github.name || github.login;
		}

		if (!returnObject.bio) {
			returnObject.bio = sanitizeHtml(github.bioHTML || '');
		} else {
			returnObject.bio = await parseMarkdown(returnObject.bio);
		}

		if (!returnObject.mainUrl) {
			if (github.websiteUrl) {
				returnObject.mainUrl =
					github.websiteUrl.slice(0, 4) !== 'http'
						? `https://${github.websiteUrl}`
						: github.websiteUrl;
			} else {
				returnObject.mainUrl = github.url;
			}
		}

		if (!data.accounts) {
			data.accounts = [{ type: 'github', username: github.login }];
		}

		if (
			github.twitterUsername &&
			!data.accounts.find((account) => account.type === 'twitter')
		) {
			data.accounts.push({
				type: 'twitter',
				username: github.twitterUsername,
			});
		}

		if (!data.accounts.find((account) => account.type === 'github')) {
			data.accounts = [
				{ type: 'github', username: github.login },
				...data.accounts,
			];
		}

		returnObject.accounts = data.accounts
			.map((account): FixedUpUserAccount | null => {
				switch (account.type) {
					case 'github':
						if (!account.username) {
							return null;
						}
						return {
							...account,
							Icon: 'GitHub',
							url: `https://github.com/${account.username}`,
							title: `${returnObject.name} on GitHub`,
						};

					case 'linkedin':
						if (!account.username) {
							return null;
						}
						return {
							...account,
							Icon: 'LinkedIn',
							url: `https://www.linkedin.com/in/${account.username}`,
							title: `${returnObject.name} on LinkedIn`,
						};

					case 'dev':
						if (!account.username) {
							return null;
						}
						return {
							...account,
							Icon: 'Dev',
							url: `https://dev.to/${account.username}`,
							title: `${returnObject.name} on DEV.to`,
						};

					case 'twitter':
						if (!account.username) {
							return null;
						}
						return {
							...account,
							Icon: 'Twitter',
							url: `https://x.com/${account.username}`,
							title: `${returnObject.name} on Twitter`,
						};

					case 'twitch':
						if (!account.username) {
							return null;
						}
						return {
							...account,
							Icon: 'Twitch',
							url: `https://www.twitch.tv/${account.username}`,
							title: `${returnObject.name} on Twitch`,
						};

					case 'medium':
						if (!account.username) {
							return null;
						}
						return {
							...account,
							Icon: 'Medium',
							url: `https://medium.com/@${account.username}`,
							title: `${returnObject.name} on Medium`,
						};

					case 'hashnode':
						if (!account.username) {
							return null;
						}
						return {
							...account,
							Icon: 'HashNode',
							url: `https://hashnode.com/@${account.username}`,
							title: `${returnObject.name} on HashNode`,
						};

					case 'youtube':
						if ('channelId' in account && !!account.channelId) {
							return {
								...account,
								Icon: 'YouTube',
								url: `https://www.youtube.com/channel/${account.channelId}`,
								title: `${returnObject.name} on YouTube`,
							};
						}

						if ('customUrl' in account && !!account.customUrl) {
							return {
								...account,
								Icon: 'YouTube',
								url: account.customUrl,
								title: `${returnObject.name} on YouTube`,
							};
						}

						return null;

					case 'mastodon':
						return {
							...account,
							Icon: 'Mastodon',
							type: 'mastodon',
							title: account.title || account.url,
						};

					case 'website':
						return {
							...account,
							Icon: 'Website',
							type: 'website',
							title: account.title || account.url,
						};

					default:
						return null;
				}
			})
			.filter(nonNullable);

		return returnObject;
	};
	// https://github.com/Virtual-Coffee/virtualcoffee.io/pull/586/commits/97fd4757ae3db5f9fd2b0c1cad117fe8211fcc16

	const filteredCore = await Promise.all(core.map(fixupData));
	const filteredMembers = await Promise.all(members.map(fixupData));
	return {
		core: filteredCore.filter(Boolean),
		members: filteredMembers.filter(Boolean),
	};
}

export const getMembers = defineSource({
	what: 'GitHub member data',
	key: 'members',
	tag: 'members',
	revalidate: 86400,
	configured: () => Boolean(process.env.GITHUB_TOKEN),
	fetch: () => loadUserData(fetchMemberGithubData),
	mock: () => loadUserData(loadMockMemberData),
}).get;
