import { Inject } from "@nestjs/common"
import { BBox } from "geojson"
import { transit_realtime as GtfsRt } from "gtfs-realtime-bindings"
import ms from "ms"
import { PinoLogger } from "nestjs-pino"
import { DateTimeService } from "src/modules/datetime/datetime.service"
import type {
  FeedContext,
  FeedProvider,
  RouteAtStop,
  Stop,
  StopRoute,
  SyncOptions,
  TripStop,
} from "src/modules/feed/interfaces/feed-provider.interface"
import { DeepReadonly } from "ts-essentials"
import { RegisterFeedProvider } from "../../decorators/feed-provider.decorator"
import { FEED_CONTEXT } from "../../feed-context"
import { StopNotFoundError } from "../../feed.errors"
import {
  cacheKeyFromParts,
  FeedCacheService,
} from "../feed-cache/feed-cache.service"
import { GtfsConfigSchema, type GtfsConfig } from "./config"
import { GtfsDbService } from "./gtfs-db.service"
import { GtfsMetricsService } from "./gtfs-metrics.service"
import { GtfsRealtimeService } from "./gtfs-realtime.service"
import { FeedNeverSyncedError } from "./gtfs.errors"
import { getFeedInfo } from "./queries/get-feed-info.queries"
import { getStopBounds } from "./queries/get-stop-bounds.queries"
import { getStop } from "./queries/get-stop.queries"
import { listRoutesForStop } from "./queries/list-routes-for-stop.queries"
import {
  getScheduleForRouteAtStop,
  IGetScheduleForRouteAtStopResult,
} from "./queries/list-schedule-for-route.queries"
import { listStopsInArea } from "./queries/list-stops-in-area.queries"
import { listStops } from "./queries/list-stops.queries"
import { GtfsSyncService } from "./sync/gtfs-sync.service"
import { getImportMetadata } from "./sync/queries/get-import-metadata.queries"

const TripScheduleRelationship = GtfsRt.TripDescriptor.ScheduleRelationship

const StopTimeScheduleRelationship =
  GtfsRt.TripUpdate.StopTimeUpdate.ScheduleRelationship

type ITripUpdate = GtfsRt.ITripUpdate

const SECONDS_PER_DAY = 24 * 60 * 60
const routeLabelCollator = new Intl.Collator("es", { numeric: true })

type RouteDirection = "outbound" | "inbound"

interface RouteDirectionCandidate {
  route: StopRoute
  routeLongName: string | null
  stopName: string | null
}

@RegisterFeedProvider("gtfs")
export class GtfsService implements FeedProvider {
  private feedCode: string
  private config: GtfsConfig

  constructor(
    @Inject(FEED_CONTEXT) { feedCode, config }: FeedContext<GtfsConfig>,
    private readonly cache: FeedCacheService,
    private readonly db: GtfsDbService,
    private readonly syncService: GtfsSyncService,
    private readonly realtimeService: GtfsRealtimeService,
    private readonly metricsService: GtfsMetricsService,
    private readonly dateTime: DateTimeService,
    private readonly logger: PinoLogger,
  ) {
    this.feedCode = feedCode
    this.config = config
    this.logger.setContext(`${GtfsService.name}[${feedCode}]`)
    this.metricsService.activate()
  }

  static validateConfig(config: any): GtfsConfig {
    return GtfsConfigSchema.parse(config)
  }

  async healthCheck(): Promise<void> {
    const result = await this.syncService.hasEverSynced()
    if (!result) {
      throw new FeedNeverSyncedError(this.feedCode)
    }
  }

  async getAgencyBounds(): Promise<DeepReadonly<BBox>> {
    return this.cache.cached(
      "agencyBounds",
      async () => {
        const [stopBounds] = await getStopBounds.run(undefined, this.db)

        return [
          stopBounds.min_lon,
          stopBounds.min_lat,
          stopBounds.max_lon,
          stopBounds.max_lat,
        ] as [number, number, number, number]
      },
      ms("24h"),
    )
  }

  async sync(opts?: SyncOptions): Promise<void> {
    await this.syncService.import(opts)
    await Promise.all(
      ["agencyBounds", "feedInfo", "lastSync"].map((key) =>
        this.cache.invalidate(key),
      ),
    )
  }

  async getLastSync(): Promise<Date | null> {
    const importedAt = await this.cache.cached(
      "lastSync",
      async () => {
        const [metadata] = await getImportMetadata.run(
          {
            feedCode: this.feedCode,
          },
          this.db,
        )

        if (!metadata) {
          return null
        }

        return metadata.imported_at
      },
      ms("5m"),
    )

    if (!importedAt) {
      return null
    }

    return new Date(importedAt)
  }

  async getMetadata(): Promise<Record<string, any>> {
    return this.cache.cached(
      "feedInfo",
      async () => {
        const [metadata] = await getFeedInfo.run(undefined, this.db)

        return {
          feedPublisherName: metadata?.feed_publisher_name,
          feedPublisherUrl: metadata?.feed_publisher_url,
          feedLang: metadata?.feed_lang,
          feedStartDate: metadata?.feed_start_date,
          feedEndDate: metadata?.feed_end_date,
          feedVersion: metadata?.feed_version,
          supportsGtfsRealtime: !!this.config.rtTripUpdates,
        }
      },
      ms("5m"),
    )
  }

  private removeFromStart(str: string, substrs: string[]): string {
    for (const substr of substrs) {
      if (str.startsWith(substr)) {
        return str.slice(substr.length).trim()
      }
    }

    return str
  }

  private removeRouteNameFromHeadsign(
    routeShortName: string | null,
    headsign: string,
  ): string {
    if (!routeShortName) {
      return headsign.trim()
    }

    if (!headsign) {
      return ""
    }

    return this.removeFromStart(headsign.trim(), [
      `${routeShortName} `,
      `${routeShortName} - `,
      `${routeShortName}: `,
    ])
  }

  async getScheduleForRouteAtStop(
    routeId: string,
    stopId: string,
    dayOffset: number,
  ): Promise<ReadonlyArray<DeepReadonly<IGetScheduleForRouteAtStopResult>>> {
    const now = this.dateTime.now().getTime()

    const dateKey = new Date(now)
    dateKey.setDate(dateKey.getDate() + dayOffset)
    dateKey.setHours(12 % (dateKey.getHours() + 1), 0, 0, 0)

    const cacheKey = cacheKeyFromParts(
      "schedule",
      routeId,
      stopId,
      dateKey.getTime(),
    )
    return this.cache.cached(
      cacheKey,
      async () => {
        const result = await getScheduleForRouteAtStop.run(
          {
            nowUnixTime: this.dateTime.now().getTime() / 1000,
            routeId,
            stopId,
            dayOffset,
          },
          this.db,
        )

        return result
      },
      ms("12h"),
    )
  }

  async listStops(): Promise<ReadonlyArray<DeepReadonly<Stop>>> {
    return this.cache.cached(
      "stops",
      async () => {
        const stops = await listStops.run(undefined, this.db)

        return stops.map((stop) => ({
          stopId: stop.stop_id,
          stopCode: stop.stop_code,
          name: stop.stop_name ?? "Unnamed Stop",
          lat: stop.stop_lat!,
          lon: stop.stop_lon!,
        }))
      },
      ms("24h"),
    )
  }

  async getStopsInArea(
    bbox: [number, number, number, number],
  ): Promise<Stop[]> {
    const stops = await listStopsInArea.run(
      {
        minLon: bbox[0],
        minLat: bbox[1],
        maxLon: bbox[2],
        maxLat: bbox[3],
      },
      this.db,
    )

    return stops.map((stop) => ({
      stopId: stop.stop_id,
      stopCode: stop.stop_code,
      name: stop.stop_name ?? "Unnamed Stop",
      lat: stop.stop_lat!,
      lon: stop.stop_lon!,
    }))
  }

  async getStop(stopId: string): Promise<Stop> {
    return this.cache.cached(
      `stop-${stopId}`,
      async () => {
        const [stop] = await getStop.run({ stopId }, this.db)
        if (!stop) {
          throw new StopNotFoundError(stopId)
        }

        return {
          stopId: stop.stop_id,
          stopCode: stop.stop_code,
          name: stop.stop_name ?? "Unnamed Stop",
          lat: stop.stop_lat ?? 0,
          lon: stop.stop_lon ?? 0,
        }
      },
      ms("24h"),
    )
  }

  async getRoutesForStop(
    stopId: string,
  ): Promise<ReadonlyArray<DeepReadonly<StopRoute>>> {
    return this.cache.cached(
      `routesForStop-v7-${stopId}`,
      async () => {
        const routes = await listRoutesForStop.run(
          {
            stopId,
          },
          this.db,
        )

        const candidates = routes.map<RouteDirectionCandidate>((route) => ({
          route: {
            routeId: route.route_id,
            routeIds: route.route_ids,
            color: route.route_color?.replaceAll("#", "").trim() || null,
            name: route.route_name ?? "Unnamed Route",
            direction: route.direction,
            headsigns: (Array.isArray(route.headsigns) ? route.headsigns : [])
              .filter(
                (headsign): headsign is string =>
                  typeof headsign === "string" &&
                  headsign.trim() !== "" &&
                  !/\bCIVIS\b/i.test(headsign),
              )
              .map((headsign) =>
                this.removeRouteNameFromHeadsign(route.route_name, headsign),
              ),
          },
          routeLongName: route.route_long_name,
          stopName: route.stop_name,
        }))

        return this.groupRoutesByDirection(candidates)
      },
      ms("24h"),
    )
  }

  private parseRouteEndpoints(
    routeLongName: string | null,
  ): { origin: string; destination: string } | null {
    const endpoints = routeLongName?.trim().match(/^(.+?)\s+-\s*(.+)$/)
    if (!endpoints) {
      return null
    }

    return {
      origin: endpoints[1].trim(),
      destination: endpoints[2].trim(),
    }
  }

  private normalizeRouteEndpoint(value: string): string {
    return value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
  }

  private groupRoutesByDirection(
    candidates: RouteDirectionCandidate[],
  ): StopRoute[] {
    const candidatesByLine = new Map<string, RouteDirectionCandidate[]>()

    for (const candidate of candidates) {
      const { name, color } = candidate.route
      const lineKey = JSON.stringify([name, color])
      const lineCandidates = candidatesByLine.get(lineKey) ?? []
      lineCandidates.push(candidate)
      candidatesByLine.set(lineKey, lineCandidates)
    }

    const groupedRoutes = new Map<
      string,
      {
        routeIds: Set<string>
        name: string
        color: string | null
        direction: RouteDirection | null
        headsigns: Set<string>
      }
    >()

    for (const lineCandidates of candidatesByLine.values()) {
      const routeDirections = new Map<string, RouteDirection>()
      const directionHeadsigns = new Map<RouteDirection, Set<string>>([
        ["outbound", new Set()],
        ["inbound", new Set()],
      ])
      const pairedRouteIds = new Set<string>()

      for (const candidate of lineCandidates) {
        const routeId = candidate.route.routeId
        if (pairedRouteIds.has(routeId)) {
          continue
        }

        const endpoints = this.parseRouteEndpoints(candidate.routeLongName)
        if (!endpoints) {
          continue
        }

        const normalizedOrigin = this.normalizeRouteEndpoint(endpoints.origin)
        const normalizedDestination = this.normalizeRouteEndpoint(
          endpoints.destination,
        )
        const reverseCandidate = lineCandidates.find((other) => {
          if (
            other.route.routeId === routeId ||
            pairedRouteIds.has(other.route.routeId)
          ) {
            return false
          }

          const otherEndpoints = this.parseRouteEndpoints(other.routeLongName)
          return (
            otherEndpoints !== null &&
            this.normalizeRouteEndpoint(otherEndpoints.origin) ===
              normalizedDestination &&
            this.normalizeRouteEndpoint(otherEndpoints.destination) ===
              normalizedOrigin
          )
        })

        if (!reverseCandidate) {
          continue
        }

        const normalizedStopName = this.normalizeRouteEndpoint(
          candidate.stopName ?? "",
        )
        let outboundCandidate: RouteDirectionCandidate
        let inboundCandidate: RouteDirectionCandidate

        if (normalizedStopName === normalizedOrigin) {
          outboundCandidate = candidate
          inboundCandidate = reverseCandidate
        } else if (normalizedStopName === normalizedDestination) {
          outboundCandidate = reverseCandidate
          inboundCandidate = candidate
        } else {
          const score = (
            routeCandidate: RouteDirectionCandidate,
            direction: RouteDirection,
          ) => {
            const candidateHeadsigns = new Set(
              routeCandidate.route.headsigns.map((headsign) =>
                this.normalizeRouteEndpoint(headsign),
              ),
            )
            const knownHeadsigns = directionHeadsigns.get(direction)!
            return Array.from(candidateHeadsigns).filter((headsign) =>
              knownHeadsigns.has(headsign),
            ).length
          }

          const candidateAsOutboundScore =
            score(candidate, "outbound") + score(reverseCandidate, "inbound")
          const reverseAsOutboundScore =
            score(reverseCandidate, "outbound") + score(candidate, "inbound")

          if (candidateAsOutboundScore > reverseAsOutboundScore) {
            outboundCandidate = candidate
            inboundCandidate = reverseCandidate
          } else if (reverseAsOutboundScore > candidateAsOutboundScore) {
            outboundCandidate = reverseCandidate
            inboundCandidate = candidate
          } else {
            ;[outboundCandidate, inboundCandidate] = [
              candidate,
              reverseCandidate,
            ].sort((a, b) => a.route.routeId.localeCompare(b.route.routeId))
          }
        }

        routeDirections.set(outboundCandidate.route.routeId, "outbound")
        routeDirections.set(inboundCandidate.route.routeId, "inbound")
        pairedRouteIds.add(routeId)
        pairedRouteIds.add(reverseCandidate.route.routeId)

        for (const headsign of outboundCandidate.route.headsigns) {
          directionHeadsigns
            .get("outbound")!
            .add(this.normalizeRouteEndpoint(headsign))
        }
        for (const headsign of inboundCandidate.route.headsigns) {
          directionHeadsigns
            .get("inbound")!
            .add(this.normalizeRouteEndpoint(headsign))
        }
      }

      for (const candidate of lineCandidates) {
        const routeId = candidate.route.routeId
        let direction: RouteDirection | null =
          routeDirections.get(routeId) ?? null

        if (!direction) {
          const endpoints = this.parseRouteEndpoints(candidate.routeLongName)
          if (endpoints) {
            const normalizedStopName = this.normalizeRouteEndpoint(
              candidate.stopName ?? "",
            )
            if (
              normalizedStopName ===
              this.normalizeRouteEndpoint(endpoints.origin)
            ) {
              direction = "outbound"
            } else if (
              normalizedStopName ===
              this.normalizeRouteEndpoint(endpoints.destination)
            ) {
              direction = "inbound"
            }
          }
        }

        if (!direction) {
          const headsigns = new Set(
            candidate.route.headsigns.map((headsign) =>
              this.normalizeRouteEndpoint(headsign),
            ),
          )
          const score = (candidateDirection: RouteDirection) =>
            Array.from(headsigns).filter((headsign) =>
              directionHeadsigns.get(candidateDirection)!.has(headsign),
            ).length
          const outboundScore = score("outbound")
          const inboundScore = score("inbound")

          if (outboundScore > inboundScore) {
            direction = "outbound"
          } else if (inboundScore > outboundScore) {
            direction = "inbound"
          }
        }

        direction ??= candidate.route.direction ?? null
        const routeIds = candidate.route.routeIds ?? [routeId]
        const routeGroupKey = JSON.stringify([
          candidate.route.name,
          candidate.route.color,
          direction,
          direction ? null : routeId,
        ])
        const group = groupedRoutes.get(routeGroupKey) ?? {
          routeIds: new Set<string>(),
          name: candidate.route.name,
          color: candidate.route.color,
          direction,
          headsigns: new Set<string>(),
        }

        routeIds.forEach((id) => group.routeIds.add(id))
        candidate.route.headsigns.forEach((headsign) =>
          group.headsigns.add(headsign),
        )
        groupedRoutes.set(routeGroupKey, group)
      }
    }

    return Array.from(groupedRoutes.values())
      .map((group) => {
        const routeIds = Array.from(group.routeIds).sort()
        return {
          routeId: routeIds[0],
          routeIds,
          name: group.name,
          color: group.color,
          direction: group.direction,
          headsigns: Array.from(group.headsigns).sort((a, b) =>
            routeLabelCollator.compare(a, b),
          ),
        }
      })
      .sort(
        (a, b) =>
          routeLabelCollator.compare(a.name, b.name) ||
          routeLabelCollator.compare(a.routeId, b.routeId),
      )
  }

  /**
   * How many service days before today can still have trips running. A stop
   * time of 24:00:00 or later belongs to an earlier service day, so a feed
   * whose trips run past 48:00:00 needs more than one day.
   */
  private async getServiceDaysToLookBack(): Promise<number> {
    return this.cache.cached(
      "serviceDaysToLookBack",
      async () => {
        const [metadata] = await getImportMetadata.run(
          { feedCode: this.feedCode },
          this.db,
        )

        const maxStopTimeSeconds = metadata?.max_stop_time_seconds ?? 0
        return Math.max(1, Math.floor(maxStopTimeSeconds / SECONDS_PER_DAY))
      },
      ms("5m"),
    )
  }

  async getUpcomingTripsForRoutesAtStops(
    routes: RouteAtStop[],
  ): Promise<TripStop[]> {
    const serviceDaysToLookBack = await this.getServiceDaysToLookBack()
    const scheduleDates = Array.from(
      { length: serviceDaysToLookBack + 2 },
      (_, index) => index - serviceDaysToLookBack,
    )

    const now = this.dateTime.now().getTime()

    const uniqueRouteIds = Array.from(new Set(routes.map((r) => r.routeId)))

    let tripUpdates: ReadonlyArray<DeepReadonly<ITripUpdate>> = []
    try {
      tripUpdates = await this.realtimeService.getTripUpdates(uniqueRouteIds)
    } catch (e: any) {
      this.logger.warn(
        { err: e, routeIds: uniqueRouteIds },
        "Failed to fetch trip updates; using schedule",
      )
    }

    const tripUpdateIndex =
      this.realtimeService.buildTripUpdateIndex(tripUpdates)

    const tripStops: TripStop[] = []
    const seenTrips = new Set<string>()

    for (const scheduleDate of scheduleDates) {
      const staticTrips = (
        await Promise.all(
          routes.map(({ routeId, stopId }) =>
            this.getScheduleForRouteAtStop(routeId, stopId, scheduleDate),
          ),
        )
      ).flat()

      staticTrips.forEach((staticTrip) => {
        const { tripUpdate, stopTimeUpdate, vehicle } =
          this.realtimeService.matchTripToTripUpdate(
            staticTrip,
            tripUpdateIndex,
          )

        const { arrivalTime, departureTime, isRealtime } =
          this.realtimeService.resolveTripTimes(staticTrip, stopTimeUpdate)

        if (departureTime.getTime() < now) {
          return
        }

        // A trip is "feasibly active" if it arrives or departs within 4 hours
        // and is used to determine if we should apply cancellations or skips
        // to the trip
        const tripIsFeasiblyActive =
          Math.min(
            Math.abs(arrivalTime.getTime() - now),
            Math.abs(departureTime.getTime() - now),
          ) < ms("4h")

        // Apply cancelled or skipped updates to trips that:
        //   - we infer are active *or*
        //   - explicitly have the same start date as the trip
        if (
          tripIsFeasiblyActive ||
          tripUpdate?.trip?.startDate === staticTrip.start_date
        ) {
          if (
            tripUpdate?.trip?.scheduleRelationship ===
            TripScheduleRelationship.CANCELED
          ) {
            return
          }

          if (
            stopTimeUpdate?.scheduleRelationship ===
            StopTimeScheduleRelationship.SKIPPED
          ) {
            return
          }
        }

        const dedupKey = `${staticTrip.trip_id}-${arrivalTime.getTime()}-${departureTime.getTime()}`
        if (seenTrips.has(dedupKey)) {
          return
        }
        seenTrips.add(dedupKey)

        tripStops.push({
          tripId: staticTrip.trip_id,
          routeId: staticTrip.route_id,
          stopId: staticTrip.stop_id,
          routeName: staticTrip.route_name ?? "Unnamed Route",
          routeColor:
            staticTrip.route_color?.replaceAll("#", "").trim() || null,
          directionId: staticTrip.direction_id,
          headsign: staticTrip.stop_headsign
            ? this.removeRouteNameFromHeadsign(
                staticTrip.route_name,
                staticTrip.stop_headsign,
              )
            : "",
          stopName: staticTrip.stop_name ?? "Unnamed Stop",
          arrivalTime,
          departureTime,
          vehicle: isRealtime ? vehicle : null,
          isRealtime,
        })
      })
    }

    return tripStops
  }
}
