import { PreparedQuery } from "@pgtyped/runtime"

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json }

export interface IListRoutesForStopParams {
  stopId: string
}

export interface IListRoutesForStopResult {
  direction: "outbound" | "inbound" | null
  headsigns: Json | null
  route_color: string | null
  route_id: string
  route_ids: string[]
  route_name: string
}

export interface IListRoutesForStopQuery {
  params: IListRoutesForStopParams
  result: IListRoutesForStopResult
}

const listRoutesForStopIR: any = {
  usedParamSet: { stopId: true },
  params: [
    {
      name: "stopId",
      required: true,
      transform: { type: "scalar" },
      locs: [{ a: 1719, b: 1726 }],
    },
  ],
  statement: `WITH route_stop_trips AS (
  SELECT
    routes.route_id,
    COALESCE(
      NULLIF(TRIM(routes.route_short_name), ''),
      NULLIF(TRIM(routes.route_long_name), ''),
      'Unnamed Route'
    ) AS route_name,
    routes.route_color,
    CASE
      WHEN stop_times.stop_sequence = trip_bounds.first_stop_sequence
        THEN 'outbound'
      WHEN stop_times.stop_sequence = trip_bounds.last_stop_sequence
        THEN 'inbound'
      ELSE COALESCE(trips.direction_id::text, 'unknown')
    END AS service_direction,
    COALESCE(
      CASE
        WHEN stop_times.stop_headsign !~* '(^|[^[:alnum:]])CIVIS([^[:alnum:]]|$)'
          THEN NULLIF(TRIM(stop_times.stop_headsign), '')
      END,
      CASE
        WHEN trips.trip_headsign !~* '(^|[^[:alnum:]])CIVIS([^[:alnum:]]|$)'
          THEN NULLIF(TRIM(trips.trip_headsign), '')
      END,
      NULLIF(TRIM(terminal_stop.stop_name), '')
    ) AS headsign
  FROM "stop_times" stop_times
  INNER JOIN "trips" trips ON stop_times.trip_id = trips.trip_id
  INNER JOIN "routes" routes ON trips.route_id = routes.route_id
  LEFT JOIN LATERAL (
    SELECT
      MIN(trip_stop_times.stop_sequence) AS first_stop_sequence,
      MAX(trip_stop_times.stop_sequence) AS last_stop_sequence
    FROM "stop_times" trip_stop_times
    WHERE trip_stop_times.trip_id = trips.trip_id
  ) trip_bounds ON true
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
)
SELECT
  MIN(route_id) AS route_id,
  ARRAY_AGG(DISTINCT route_id ORDER BY route_id) AS route_ids,
  route_name,
  route_color,
  CASE
    WHEN service_direction IN ('outbound', 'inbound') THEN service_direction
    ELSE NULL
  END AS direction,
  JSON_AGG(DISTINCT headsign) FILTER (WHERE headsign IS NOT NULL) AS headsigns
FROM route_stop_trips
GROUP BY route_name, route_color, service_direction
ORDER BY route_name, service_direction`,
}

export const listRoutesForStop = new PreparedQuery<
  IListRoutesForStopParams,
  IListRoutesForStopResult
>(listRoutesForStopIR)
