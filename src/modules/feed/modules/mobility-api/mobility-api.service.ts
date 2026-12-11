import { Inject, Injectable } from "@nestjs/common"
import type { BBox } from "geojson"
import ms from "ms"
import { DateTimeService } from "src/modules/datetime/datetime.service"
import type {
  FeedContext,
  FeedProvider,
  RouteAtStop,
  Stop,
  StopRoute,
  TripStop,
} from "src/modules/feed/interfaces/feed-provider.interface"
import type { DeepReadonly } from "ts-essentials"
import { z } from "zod"
import { RegisterFeedProvider } from "../../decorators/feed-provider.decorator"
import { FEED_CONTEXT } from "../../feed-context"
import { StopNotFoundError } from "../../feed.errors"
import {
  FeedCacheService,
  cacheKeyFromParts,
} from "../feed-cache/feed-cache.service"
import { MobilityApiConfig, MobilityApiConfigSchema } from "./config"

const entityIdSchema = z.union([z.string(), z.number()])

const stopSchema = z.object({
  id: entityIdSchema,
  description: z.string().nullable().optional(),
  latitude: z.number(),
  longitude: z.number(),
})

const stopsResponseSchema = z.object({
  data: z.array(stopSchema),
})

const busSchema = z.object({
  id: entityIdSchema,
  time: z.union([z.string(), z.number()]),
})

const tripSchema = z.object({
  id: entityIdSchema,
  description: z.string().nullable().optional(),
  destination: z.string().nullable().optional(),
  isOutbound: z.boolean().nullable().optional(),
})

const arrivalSchema = z.object({
  lineId: entityIdSchema,
  tripId: entityIdSchema,
  buses: z.object({
    next: busSchema.nullable().optional(),
    future: z.array(busSchema).optional(),
  }),
})

const lineSchema = z.object({
  id: entityIdSchema,
  code: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  color: z
    .object({ background: z.string().nullable().optional() })
    .nullable()
    .optional(),
  trips: z.array(tripSchema).optional(),
})

const nearbyStopSchema = stopSchema.extend({
  arrivals: z.array(arrivalSchema).optional(),
  lines: z.array(lineSchema).optional(),
})

const nearbyStopsResponseSchema = z.object({
  data: z.array(nearbyStopSchema),
})

type MobilityStop = z.infer<typeof stopSchema>
type MobilityNearbyStop = DeepReadonly<z.infer<typeof nearbyStopSchema>>

const routeLabelCollator = new Intl.Collator("es", { numeric: true })
const directionRouteIdSeparator = "~"
const directionRouteIdPattern = new RegExp(
  `^(.*)${directionRouteIdSeparator}(outbound|inbound)$`,
)

@Injectable()
@RegisterFeedProvider("server")
export class MobilityApiService implements FeedProvider {
  private readonly baseUrl: URL
  private readonly config: Readonly<MobilityApiConfig>

  constructor(
    @Inject(FEED_CONTEXT)
    { config }: FeedContext<MobilityApiConfig>,
    private readonly cache: FeedCacheService,
    private readonly dateTime: DateTimeService,
  ) {
    this.config = config
    this.baseUrl = new URL(`${config.url.replace(/\/+$/, "")}/`)
  }

  static validateConfig(config: unknown): MobilityApiConfig {
    return MobilityApiConfigSchema.parse(config)
  }

  private async request<T>(
    path: string,
    schema: z.ZodType<T>,
    query?: Record<string, string>,
  ): Promise<T> {
    const url = new URL(path, this.baseUrl)
    for (const [key, value] of Object.entries(query ?? {})) {
      url.searchParams.set(key, value)
    }

    const response = await fetch(url, {
      signal: AbortSignal.timeout(this.config.timeout),
    })
    if (!response.ok) {
      throw new Error(
        `Mobility API request failed with status ${response.status}: ${url}`,
      )
    }

    return schema.parse(await response.json())
  }

  private async fetchStops(): Promise<MobilityStop[]> {
    const response = await this.request("stops", stopsResponseSchema)
    return response.data
  }

  private async fetchNearbyStops(
    latitude: number,
    longitude: number,
  ): Promise<MobilityNearbyStop[]> {
    const response = await this.request(
      "stops/nearby",
      nearbyStopsResponseSchema,
      {
        latitude: String(latitude),
        longitude: String(longitude),
        limit: "1",
      },
    )
    return response.data
  }

  private mapStop(stop: MobilityStop): Stop {
    return {
      stopId: String(stop.id),
      stopCode: null,
      name: stop.description ?? "",
      lat: stop.latitude,
      lon: stop.longitude,
    }
  }

  private async getNearbyStop(stop: Stop): Promise<MobilityNearbyStop | null> {
    return this.cache.cached(
      cacheKeyFromParts("nearbyStop", stop.stopId),
      async () => {
        const nearbyStops = await this.fetchNearbyStops(stop.lat, stop.lon)
        return (
          nearbyStops.find(
            (nearbyStop) => String(nearbyStop.id) === stop.stopId,
          ) ?? null
        )
      },
      ms("15s"),
    )
  }

  async healthCheck(): Promise<void> {
    const stops = await this.fetchStops()
    if (stops.length === 0) {
      throw new Error("Mobility API returned no stops")
    }
  }

  async getLastSync(): Promise<Date | null> {
    return null
  }

  async getMetadata(): Promise<Record<string, unknown>> {
    return { server: this.config.url }
  }

  async getAgencyBounds(): Promise<DeepReadonly<BBox>> {
    return this.cache.cached(
      "agencyBounds",
      async () => {
        const stops = await this.fetchStops()
        if (stops.length === 0) {
          throw new Error("Cannot calculate bounds from an empty stop list")
        }

        return [
          Math.min(...stops.map((stop) => stop.longitude)),
          Math.min(...stops.map((stop) => stop.latitude)),
          Math.max(...stops.map((stop) => stop.longitude)),
          Math.max(...stops.map((stop) => stop.latitude)),
        ] as BBox
      },
      ms("30m"),
    )
  }

  async listStops(): Promise<ReadonlyArray<Stop>> {
    return this.cache.cached(
      "allStops",
      async () => (await this.fetchStops()).map((stop) => this.mapStop(stop)),
      ms("30m"),
    )
  }

  async getStop(stopId: string): Promise<Stop> {
    const stop = (await this.listStops()).find((candidate) => {
      return candidate.stopId === stopId
    })
    if (!stop) {
      throw new StopNotFoundError(stopId)
    }
    return stop
  }

  async getStopsInArea(bbox: BBox): Promise<ReadonlyArray<Stop>> {
    const [minLongitude, minLatitude, maxLongitude, maxLatitude] = bbox
    return (await this.listStops()).filter(
      ({ lat, lon }) =>
        lon >= minLongitude &&
        lon <= maxLongitude &&
        lat >= minLatitude &&
        lat <= maxLatitude,
    )
  }

  async getRoutesForStop(stopId: string): Promise<ReadonlyArray<StopRoute>> {
    const stop = await this.getStop(stopId)
    const nearbyStop = await this.getNearbyStop(stop)
    if (!nearbyStop) {
      return []
    }

    const routeGroups = (nearbyStop.lines ?? [])
      .flatMap((line): { lineId: string; route: StopRoute }[] => {
        const headsignsByDirection = new Map<boolean, Set<string>>()

        for (const trip of line.trips ?? []) {
          const outbound = trip.isOutbound === true
          const headsigns =
            headsignsByDirection.get(outbound) ?? new Set<string>()
          const destination = trip.destination?.trim()

          if (destination) {
            headsigns.add(destination)
          }

          headsignsByDirection.set(outbound, headsigns)
        }

        const lineId = String(line.id)
        const route = {
          routeId: lineId,
          name: line.code || line.description || "Unnamed route",
          color: line.color?.background || null,
        }

        if (headsignsByDirection.size === 0) {
          return [
            {
              lineId,
              route: { ...route, direction: null, headsigns: [] },
            },
          ]
        }

        const isSplitByDirection = headsignsByDirection.size > 1
        return Array.from(
          headsignsByDirection,
          ([outbound, headsigns]): { lineId: string; route: StopRoute } => {
            const direction = outbound ? "outbound" : "inbound"
            return {
              lineId,
              route: {
                ...route,
                routeId: isSplitByDirection
                  ? `${lineId}${directionRouteIdSeparator}${direction}`
                  : lineId,
                direction,
                headsigns: Array.from(headsigns).sort((a, b) =>
                  routeLabelCollator.compare(a, b),
                ),
              },
            }
          },
        )
      })
      .sort(
        (a, b) =>
          routeLabelCollator.compare(a.lineId, b.lineId) ||
          (a.route.direction === "outbound" ? 0 : 1) -
            (b.route.direction === "outbound" ? 0 : 1),
      )
    return routeGroups.map(({ route }) => route)
  }

  async getUpcomingTripsForRoutesAtStops(
    routes: RouteAtStop[],
  ): Promise<TripStop[]> {
    const uniqueStopIds = [...new Set(routes.map(({ stopId }) => stopId))]
    const nearbyStops = new Map<string, MobilityNearbyStop | null>()

    await Promise.all(
      uniqueStopIds.map(async (stopId) => {
        const stop = await this.getStop(stopId)
        nearbyStops.set(stopId, await this.getNearbyStop(stop))
      }),
    )

    const now = this.dateTime.now().getTime()
    return routes.flatMap(({ routeId, stopId }) => {
      const directionSuffix = routeId.match(directionRouteIdPattern)
      const lineId = directionSuffix?.[1] ?? routeId
      const outbound =
        directionSuffix === null ? null : directionSuffix[2] === "outbound"
      const nearbyStop = nearbyStops.get(stopId)
      const line = nearbyStop?.lines?.find((candidate) => {
        return String(candidate.id) === lineId
      })
      if (!nearbyStop || !line) {
        return []
      }

      const trips = new Map(
        (line.trips ?? []).map((trip) => [String(trip.id), trip]),
      )
      return (nearbyStop.arrivals ?? [])
        .filter((arrival) => String(arrival.lineId) === lineId)
        .flatMap((arrival) => {
          const trip = trips.get(String(arrival.tripId))
          if (
            outbound !== null &&
            (!trip || (trip.isOutbound === true) !== outbound)
          ) {
            return []
          }

          const buses = [
            ...(arrival.buses.next ? [arrival.buses.next] : []),
            ...(arrival.buses.future ?? []),
          ]

          return buses.flatMap((bus) => {
            const time = String(bus.time).trim()
            if (!time) {
              return []
            }

            const minutes = Number(time)
            if (!Number.isFinite(minutes) || minutes < 0) {
              return []
            }

            const arrivalTime = new Date(now + minutes * 60_000)
            return [
              {
                tripId: `${arrival.tripId}:${bus.id}`,
                stopId,
                routeId,
                routeName: line.code || line.description || "Unnamed route",
                routeColor: line.color?.background || null,
                stopName: nearbyStop.description ?? "",
                headsign:
                  trip?.destination ||
                  trip?.description ||
                  line.description ||
                  "",
                directionId: null,
                arrivalTime,
                departureTime: arrivalTime,
                vehicle: String(bus.id),
                isRealtime: true,
              },
            ]
          })
        })
    })
  }
}
