/**
 * Repairs counters that fell behind the records they count for. A number or an id is handed out
 * once and never reused, and a counter that is too low breaks that. It runs every time a database
 * opens, on plain SQL that reads an index, and writes nothing when the counters are right.
 *
 * A data rewrite, not an operation: no audit rows.
 */
import type { Database } from 'bun:sqlite';

/** Earlier imports left the WO counter where 1.x had it, below a number a person typed or the import gave. */
export function raiseWorkOrderCounter(sqlite: Database): void {
	sqlite.run(`
		INSERT INTO designator_sequence (prefix, last_value)
		SELECT 'WO', max(CAST(substr(wo_number, 4) AS INTEGER)) AS top FROM execution
		WHERE wo_number GLOB 'WO-[0-9]*' AND substr(wo_number, 4) NOT GLOB '*[^0-9]*'
		HAVING top IS NOT NULL
		ON CONFLICT (prefix) DO UPDATE SET last_value = excluded.last_value WHERE excluded.last_value > last_value`);
}
