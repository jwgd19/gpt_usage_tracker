import {createHash} from 'node:crypto';
import {dimensions,validateHistory} from './extension/history-schema.mjs';

// One database per local profile. End time can change on early reset.
// Do not import account identifiers or opaque server window IDs.
export const OFFICIAL_SQL=`
CREATE TABLE IF NOT EXISTS official_window_snapshots(
 snapshot_id INTEGER PRIMARY KEY, window_minutes INTEGER NOT NULL,
 starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
 data_as_of INTEGER NOT NULL, observed_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
 coverage_start INTEGER, coverage_complete INTEGER, approximate INTEGER,
 boundary_tolerance_seconds REAL, accounting_complete INTEGER, used_basis_points REAL,
 surface_state TEXT NOT NULL, model_state TEXT NOT NULL,
 turn_trigger_state TEXT NOT NULL, thread_source_state TEXT NOT NULL,
 content_hash TEXT NOT NULL,
 UNIQUE(window_minutes,starts_at,data_as_of,content_hash)
);
CREATE TABLE IF NOT EXISTS official_window_breakdowns(
 snapshot_id INTEGER NOT NULL REFERENCES official_window_snapshots(snapshot_id) ON DELETE CASCADE,
 dimension TEXT NOT NULL, key TEXT NOT NULL, basis_points REAL NOT NULL,
 PRIMARY KEY(snapshot_id,dimension,key)
);
CREATE INDEX IF NOT EXISTS official_history_order ON official_window_snapshots(
 window_minutes,starts_at,data_as_of DESC,observed_at DESC,snapshot_id DESC
);
DROP VIEW IF EXISTS official_windows_latest;
CREATE VIEW official_windows_latest AS
 SELECT s.* FROM official_window_snapshots s WHERE s.snapshot_id=(
 SELECT v.snapshot_id FROM official_window_snapshots v
 WHERE v.window_minutes=s.window_minutes AND v.starts_at=s.starts_at
 ORDER BY v.data_as_of DESC,v.observed_at DESC,v.snapshot_id DESC LIMIT 1
 );`;

const bit=x=>x===null?null:Number(x);
// Caller owns the batch transaction. Reordered rows and repeated observations
// do not create new versions. Preserve corrections even at the same cutoff.
export function recordHistory(db,data,now=Date.now()){
 validateHistory(data,now);
 const add=db.prepare(`INSERT INTO official_window_snapshots
 (window_minutes,starts_at,ends_at,data_as_of,observed_at,received_at,
 coverage_start,coverage_complete,approximate,boundary_tolerance_seconds,
 accounting_complete,used_basis_points,surface_state,model_state,turn_trigger_state,thread_source_state,content_hash)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(window_minutes,starts_at,data_as_of,content_hash) DO NOTHING`);
 const row=db.prepare('INSERT INTO official_window_breakdowns VALUES(?,?,?,?)');
 let accepted=0;
 for(const p of data.periods){
  const quality=[data.coverage_start,bit(data.coverage_complete),bit(data.approximate),
   data.boundary_tolerance_seconds,bit(p.accounting_complete),p.used_basis_points];
  const states=dimensions.map(d=>p.breakdowns[d].state);
  const rows=dimensions.flatMap(d=>p.breakdowns[d].rows.map(r=>[d,r.key,r.basis_points])
   .sort((a,b)=>a[1]<b[1]?-1:a[1]>b[1]?1:0));
  const hash=createHash('sha256').update(JSON.stringify([p.ends_at,quality,states,rows])).digest('hex');
  const result=add.run(p.window_minutes,p.starts_at,p.ends_at,data.data_as_of,data.observed_at,now,...quality,...states,hash);
  if(!result.changes)continue;
  for(const values of rows)row.run(result.lastInsertRowid,...values);
  accepted++;
 }
 return {accepted,duplicates:data.periods.length-accepted};
}

export function officialWindows(db){
 // Only effective revisions are included. Flag shifted/overlapping windows
 // for review instead of treating them as independent quota periods.
 return db.prepare(`WITH ordered AS (
 SELECT *,max(ends_at) OVER (PARTITION BY window_minutes ORDER BY starts_at
 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_end,
 lead(starts_at) OVER (PARTITION BY window_minutes ORDER BY starts_at) AS next_start
 FROM official_windows_latest)
 SELECT *,CASE WHEN prev_end>starts_at OR next_start<ends_at THEN 1 ELSE 0 END AS overlap_review,
 (SELECT max(abs(samples.reset*1000-ordered.ends_at)>
      1000*max(5,coalesce(ordered.boundary_tolerance_seconds,0)))
    FROM samples WHERE source='rpc' AND minutes=ordered.window_minutes
    AND at>=ordered.starts_at AND at<ordered.ends_at AND at<=ordered.data_as_of
    AND reset IS NOT NULL) AS reset_review,
 used_basis_points / 100.0 AS used_percent FROM ordered ORDER BY starts_at,window_minutes`);
}

export function exportHistory(db,save){
 const windows=officialWindows(db);
 save('official_windows',windows.columns().map(c=>c.name).filter(k=>!['prev_end','next_start','content_hash'].includes(k)),windows.iterate());
 const details=db.prepare(`SELECT b.* FROM official_windows_latest s
 JOIN official_window_breakdowns b USING(snapshot_id)
 ORDER BY s.starts_at,s.window_minutes,b.dimension,b.key`);
 save('official_breakdowns',details.columns().map(c=>c.name),details.iterate());
}
