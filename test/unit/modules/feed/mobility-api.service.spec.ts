import { Cacheable } from "cacheable"
import { DateTimeService } from "src/modules/datetime/datetime.service"
import { FeedCacheService } from "src/modules/feed/modules/feed-cache/feed-cache.service"
import { MobilityApiConfigSchema } from "src/modules/feed/modules/mobility-api/config"
import { MobilityApiService } from "src/modules/feed/modules/mobility-api/mobility-api.service"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mock } from "vitest-mock-extended"

const feedContext = {
  feedCode: "bus",
  config: MobilityApiConfigSchema.parse({
    url: "https://server-mobility.vercel.app/api/bus",
  }),
}

function createService() {
  const cacheable = mock<Cacheable>()
  cacheable.get.mockResolvedValue(undefined)
  cacheable.set.mockResolvedValue(true)

  const cache = new FeedCacheService(cacheable, feedContext)
  const dateTime = mock<DateTimeService>()
  dateTime.now.mockReturnValue(new Date("2026-12-11T08:00:00.000Z"))

  return {
    service: new MobilityApiService(feedContext, cache, dateTime),
    cacheable,
  }
}

describe("MobilityApiService", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(input.toString())

        if (url.pathname.endsWith("/stops/nearby")) {
          return Response.json({
            data: [
              {
                id: 165,
                description: "USANDIZAGA",
                latitude: 43.5313331,
                longitude: -5.6467741,
                arrivals: [
                  {
                    lineId: 2,
                    tripId: 3,
                    buses: {
                      next: { id: 375, time: "3" },
                      future: [],
                    },
                  },
                ],
                lines: [
                  {
                    id: 2,
                    code: "2",
                    description: "EL CORTE INGLES - HOSPITAL DE CABUEÑES",
                    color: { background: "592466", text: "FFFFFF" },
                    trips: [
                      {
                        id: 3,
                        description: "L-2",
                        destination: "HOSPITAL CABUEÑES",
                      },
                    ],
                  },
                ],
              },
            ],
          })
        }

        if (url.pathname.endsWith("/stops")) {
          return Response.json({
            data: [
              {
                id: 165,
                description: "USANDIZAGA",
                latitude: 43.5313331,
                longitude: -5.6467741,
              },
              {
                id: 100,
                description: "ESTACIÓN AUTOBUSES",
                latitude: 43.5383032,
                longitude: -5.6673507,
              },
            ],
          })
        }

        return new Response(null, { status: 404 })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("uses the configured base path to fetch stops and calculate bounds", async () => {
    const { service, cacheable } = createService()

    await expect(service.getAgencyBounds()).resolves.toEqual([
      -5.6673507, 43.5313331, -5.6467741, 43.5383032,
    ])
    expect(cacheable.set).toHaveBeenCalledWith(
      "bus-agencyBounds",
      expect.any(Array),
      30 * 60 * 1000,
    )

    const requestUrl = new URL(vi.mocked(fetch).mock.calls[0][0].toString())
    expect(requestUrl.origin).toBe("https://server-mobility.vercel.app")
    expect(requestUrl.pathname).toBe("/api/bus/stops")
  })

  it("maps nearby arrivals into the feed provider trip shape", async () => {
    const { service } = createService()

    await expect(
      service.getUpcomingTripsForRoutesAtStops([
        { routeId: "2", stopId: "165" },
      ]),
    ).resolves.toEqual([
      {
        tripId: "3:375",
        stopId: "165",
        routeId: "2",
        routeName: "2",
        routeColor: "592466",
        stopName: "USANDIZAGA",
        headsign: "HOSPITAL CABUEÑES",
        directionId: null,
        arrivalTime: new Date("2026-12-11T08:03:00.000Z"),
        departureTime: new Date("2026-12-11T08:03:00.000Z"),
        vehicle: "375",
        isRealtime: true,
      },
    ])

    const nearbyUrl = new URL(vi.mocked(fetch).mock.calls[1][0].toString())
    expect(nearbyUrl.pathname).toBe("/api/bus/stops/nearby")
    expect(nearbyUrl.searchParams.get("latitude")).toBe("43.5313331")
    expect(nearbyUrl.searchParams.get("longitude")).toBe("-5.6467741")
    expect(nearbyUrl.searchParams.get("limit")).toBe("1")
  })

  it("splits routes by outbound flag and sorts routes by ID and headsigns", async () => {
    const { service } = createService()
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        Response.json({
          data: [
            {
              id: 165,
              description: "HOSPITAL DE CABUEÑES",
              latitude: 43.5313331,
              longitude: -5.6467741,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [
            {
              id: 165,
              description: "HOSPITAL DE CABUEÑES",
              latitude: 43.5313331,
              longitude: -5.6467741,
              lines: [
                {
                  id: 99,
                  code: "15",
                  trips: [
                    {
                      id: 1,
                      destination: "NUEVO ROCES",
                      isOutbound: false,
                    },
                    {
                      id: 2,
                      destination: "HOSPITAL DE CABUEÑES",
                      isOutbound: true,
                    },
                    {
                      id: 3,
                      destination: "AVILÉS",
                      isOutbound: true,
                    },
                    {
                      id: 4,
                      destination: "HOSPITAL DE CABUEÑES",
                      isOutbound: true,
                    },
                  ],
                },
                {
                  id: 42,
                  code: "B2",
                  trips: [
                    {
                      id: 5,
                      destination: "DESTINO",
                      isOutbound: true,
                    },
                  ],
                },
              ],
            },
          ],
        }),
      )

    await expect(service.getRoutesForStop("165")).resolves.toEqual([
      {
        routeId: "42",
        name: "B2",
        color: null,
        direction: "outbound",
        headsigns: ["DESTINO"],
      },
      {
        routeId: "99~outbound",
        name: "15",
        color: null,
        direction: "outbound",
        headsigns: ["AVILÉS", "HOSPITAL DE CABUEÑES"],
      },
      {
        routeId: "99~inbound",
        name: "15",
        color: null,
        direction: "inbound",
        headsigns: ["NUEVO ROCES"],
      },
    ])
  })

  it("filters scheduled arrivals by the selected route direction", async () => {
    const { service } = createService()
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        Response.json({
          data: [
            {
              id: 165,
              description: "HOSPITAL DE CABUEÑES",
              latitude: 43.5313331,
              longitude: -5.6467741,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [
            {
              id: 165,
              description: "HOSPITAL DE CABUEÑES",
              latitude: 43.5313331,
              longitude: -5.6467741,
              arrivals: [
                {
                  lineId: 15,
                  tripId: 1,
                  buses: { next: { id: 501, time: "3" } },
                },
                {
                  lineId: 15,
                  tripId: 2,
                  buses: { next: { id: 502, time: "4" } },
                },
              ],
              lines: [
                {
                  id: 15,
                  code: "15",
                  trips: [
                    {
                      id: 1,
                      destination: "HOSPITAL DE CABUEÑES",
                      isOutbound: true,
                    },
                    {
                      id: 2,
                      destination: "NUEVO ROCES",
                      isOutbound: false,
                    },
                  ],
                },
              ],
            },
          ],
        }),
      )

    await expect(
      service.getUpcomingTripsForRoutesAtStops([
        { routeId: "15~inbound", stopId: "165" },
      ]),
    ).resolves.toEqual([
      {
        tripId: "2:502",
        stopId: "165",
        routeId: "15~inbound",
        routeName: "15",
        routeColor: null,
        stopName: "HOSPITAL DE CABUEÑES",
        headsign: "NUEVO ROCES",
        directionId: null,
        arrivalTime: new Date("2026-12-11T08:04:00.000Z"),
        departureTime: new Date("2026-12-11T08:04:00.000Z"),
        vehicle: "502",
        isRealtime: true,
      },
    ])
  })

  it("caches the stop list for 30 minutes", async () => {
    const { service, cacheable } = createService()
    await service.listStops()

    expect(cacheable.set).toHaveBeenCalledWith(
      "bus-allStops",
      expect.any(Array),
      30 * 60 * 1000,
    )
  })
})
