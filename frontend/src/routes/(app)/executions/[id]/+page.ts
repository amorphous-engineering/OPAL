import { opal } from '#lib/api.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ params, fetch }) => {
	const id = Number(params.id);
	try {
		const document = await opal.using(fetch).execution.document({ id });
		return { document, error: null as string | null };
	} catch (e) {
		return {
			document: null,
			error: e instanceof Error ? e.message : 'Could not load execution'
		};
	}
};
