-- The queries that took the most database time during a load test run (make loadtest resets the
-- counts before the run). calls_per_req is calls divided by the run's HTTP requests (:reqs), which
-- shows an N+1 query as a number well above 1 next to a route that should run it once.
\pset format aligned
\pset footer off
SELECT round(total_exec_time)::bigint                         AS total_ms,
       calls,
       round((calls::numeric / NULLIF(:reqs, 0)), 3)          AS calls_per_req,
       round(mean_exec_time::numeric, 2)                      AS mean_ms,
       round(max_exec_time::numeric, 1)                       AS max_ms,
       rows,
       shared_blks_read                                       AS blks_read,
       left(regexp_replace(query, '\s+', ' ', 'g'), 160)      AS query
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
ORDER BY total_exec_time DESC
LIMIT 30;
