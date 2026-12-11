/** Types generated for queries found in "src/modules/feed/modules/gtfs/queries/list-routes-for-stop.sql" */
import { PreparedQuery } from "@pgtyped/runtime"

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json }

/** 'ListRoutesForStop' parameters type */
export interface IListRoutesForStopParams {
  stopId: string
}

/** 'ListRoutesForStop' return type */
export interface IListRoutesForStopResult {
  headsigns: Json | null
  route_color: string | null
  route_id: string
  route_long_name: string | null
  route_short_name: string | null
}

/** 'ListRoutesForStop' query type */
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
      locs: [{ a: 810, b: 817 }],
    },
  ],
  statement:
    'SELECT\n  routes.route_id,\n  routes.route_short_name,\n  routes.route_long_name,\n  routes.route_color,\n  JSON_AGG(\n    DISTINCT COALESCE(\n      NULLIF(TRIM(stop_times.stop_headsign), \'\'),\n      NULLIF(TRIM(trips.trip_headsign), \'\'),\n      NULLIF(TRIM(terminal_stop.stop_name), \'\')\n    )\n  ) AS headsigns\nFROM "stop_times" stop_times\nINNER JOIN "trips" trips ON stop_times.trip_id = trips.trip_id\nINNER JOIN "routes" routes ON trips.route_id = routes.route_id\nLEFT JOIN LATERAL (\n  SELECT terminal_stops.stop_name\n  FROM "stop_times" terminal_stop_times\n  INNER JOIN "stops" terminal_stops\n    ON terminal_stops.stop_id = terminal_stop_times.stop_id\n  WHERE terminal_stop_times.trip_id = trips.trip_id\n  ORDER BY terminal_stop_times.stop_sequence DESC\n  LIMIT 1\n) terminal_stop ON true\nWHERE stop_times.stop_id = :stopId!\nGROUP BY\n  routes.route_id,\n  routes.route_short_name,\n  routes.route_long_name,\n  routes.route_color\nORDER BY routes.route_short_name',
}

/**
 * Query generated from SQL:
 * ```
 * SELECT
 *   routes.route_id,
 *   routes.route_short_name,
 *   routes.route_long_name,
 *   routes.route_color,
 *   JSON_AGG(
 *     DISTINCT COALESCE(
 *       NULLIF(TRIM(stop_times.stop_headsign), ''),
 *       NULLIF(TRIM(trips.trip_headsign), ''),
 *       NULLIF(TRIM(terminal_stop.stop_name), '')
 *     )
 *   ) AS headsigns
 * FROM "stop_times" stop_times
 * INNER JOIN "trips" trips ON stop_times.trip_id = trips.trip_id
 * INNER JOIN "routes" routes ON trips.route_id = routes.route_id
 * LEFT JOIN LATERAL (
 *   SELECT terminal_stops.stop_name
 *   FROM "stop_times" terminal_stop_times
 *   INNER JOIN "stops" terminal_stops
 *     ON terminal_stops.stop_id = terminal_stop_times.stop_id
 *   WHERE terminal_stop_times.trip_id = trips.trip_id
 *   ORDER BY terminal_stop_times.stop_sequence DESC
 *   LIMIT 1
 * ) terminal_stop ON true
 * WHERE stop_times.stop_id = :stopId!
 * GROUP BY
 *   routes.route_id,
 *   routes.route_short_name,
 *   routes.route_long_name,
 *   routes.route_color
 * ORDER BY routes.route_short_name
 * ```
 */
export const listRoutesForStop = new PreparedQuery<
  IListRoutesForStopParams,
  IListRoutesForStopResult
>(listRoutesForStopIR)
