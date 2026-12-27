import { opal, orHttpError } from '#lib/api.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
	const client = opal.using(fetch);
	const [req, assignees, tree] = await orHttpError(
		Promise.all([
			client.requirements.dossier({ id: Number(params.id) }),
			client.org.users.directory({}),
			client.requirements.tree({})
		])
	);
	// Re-parent candidates: any number that is not this one or below it. Flow-down follows a number
	// through its live revisions, as the server's own check does.
	const live = tree.items.filter((i) => i.lifecycleState !== 'cancelled');
	const numberOf = new Map(tree.items.map((i) => [i.id, i.reqNumber]));
	const below = new Set([req.reqNumber]);
	let grew = true;
	while (grew) {
		grew = false;
		for (const i of live) {
			const parent = i.parentId === null ? undefined : numberOf.get(i.parentId);
			if (parent && below.has(parent) && !below.has(i.reqNumber)) {
				below.add(i.reqNumber);
				grew = true;
			}
		}
	}
	// Flow-down stays inside one project.
	const parents = live.filter((i) => !below.has(i.reqNumber) && i.projectId === req.projectId);
	return { req, assignees, parents };
};
