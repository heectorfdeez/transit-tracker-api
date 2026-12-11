/* @name ListRoutesForStop */
SELECT
  routes.route_id,
  routes.route_short_name,
  routes.route_long_name,
  routes.route_color,
  JSON_AGG(
    DISTINCT COALESCE(
      NULLIF(TRIM(stop_times.stop_headsign), ''),
      NULLIF(TRIM(trips.trip_headsign), ''),
      NULLIF(TRIM(terminal_stop.stop_name), '')
    )
  ) AS headsigns
FROM "stop_times" stop_times
INNER JOIN "trips" trips ON stop_times.trip_id = trips.trip_id
INNER JOIN "routes" routes ON trips.route_id = routes.route_id
LEFT JOIN LATERAL (
  SELECT terminal_stops.stop_name
  FROM "stop_times" terminal_stop_times
  INNER JOIN "stops" terminal_stops
    ON terminal_stops.stop_id = terminal_stop_times.stop_id
  WHERE terminal_stop_times.trip_id = trips.trip_id
  ORDER BY terminal_stop_times.stop_sequence DESC
  LIMIT 1
) terminal_stop ON true
WHERE stop_times.stop_id = :stopId!
GROUP BY
  routes.route_id,
  routes.route_short_name,
  routes.route_long_name,
  routes.route_color
ORDER BY routes.route_short_name;
