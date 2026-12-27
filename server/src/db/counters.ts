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

/**
 * A migration that rebuilds a table starts its id counter over from the rows that are left, so the
 * id of a deleted record would come back and bring that record's history. The audit log names every
 * id ever written, and nothing is removed from it.
 */
export function raiseIdCounters(sqlite: Database): void {
	const tables = sqlite.query("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%AUTOINCREMENT%'").all() as { name: string }[];
	for (const { name } of tables) {
		const { top } = sqlite.query('SELECT max(entity_id) AS top FROM audit_log WHERE entity = ?').get(name) as { top: number | null };
		if (top !== null) raiseIdCounter(sqlite, name, top);
	}
}

/** SQLite has no row for a table that never held one. */
export function raiseIdCounter(sqlite: Database, table: string, top: number): void {
	const row = sqlite.query('SELECT seq FROM sqlite_sequence WHERE name = ?').get(table) as { seq: number } | null;
	if (!row) sqlite.query('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(table, top);
	else if (row.seq < top) sqlite.query('UPDATE sqlite_sequence SET seq = ? WHERE name = ?').run(top, table);
}

/**
 * A 1.x database could reuse the id of a deleted step, and its versions still name that step. A
 * restore brings the step back under its own id, so no step written since may have it.
 */
export function raiseStepCounter(sqlite: Database): void {
	const { top } = sqlite.query("SELECT max(json_extract(s.value, '$.id')) AS top FROM procedure_version v, json_each(v.content, '$.steps') s").get() as { top: number | null };
	if (top !== null) raiseIdCounter(sqlite, 'procedure_step', top);
}
