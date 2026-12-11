import { Cacheable } from "cacheable"
import { PinoLogger } from "nestjs-pino"
import { DateTimeService } from "src/modules/datetime/datetime.service"
import { FeedCacheService } from "src/modules/feed/modules/feed-cache/feed-cache.service"
import { GtfsConfig } from "src/modules/feed/modules/gtfs/config"
import { GtfsDbService } from "src/modules/feed/modules/gtfs/gtfs-db.service"
import { GtfsMetricsService } from "src/modules/feed/modules/gtfs/gtfs-metrics.service"
import { GtfsRealtimeService } from "src/modules/feed/modules/gtfs/gtfs-realtime.service"
import { GtfsService } from "src/modules/feed/modules/gtfs/gtfs.service"
import { GtfsSyncService } from "src/modules/feed/modules/gtfs/sync/gtfs-sync.service"
import { mock, mockDeep, MockProxy } from "vitest-mock-extended"

function mockInMemoryCacheable(): MockProxy<Cacheable> {
  const entries = new Map<string, unknown>()
  const cacheManager = mock<Cacheable>()

  cacheManager.get.mockImplementation(
    async (key: string) => entries.get(key) as any,
  )
  cacheManager.set.mockImplementation(async (key: string, value: unknown) => {
    entries.set(key, value)
    return true
  })
  cacheManager.delete.mockImplementation(async (key: string) => {
    return entries.delete(key)
  })

  return cacheManager
}

describe("GtfsService", () => {
  let db: MockProxy<GtfsDbService>
  let cacheManager: MockProxy<Cacheable>
  let syncService: MockProxy<GtfsSyncService>
  let gtfsService: GtfsService

  beforeEach(() => {
    const feedContext = {
      feedCode: "testfeed",
      config: { static: { url: "http://localhost/gtfs.zip" } } as GtfsConfig,
    }

    const dateTime = mock<DateTimeService>()
    dateTime.now.mockReturnValue(new Date("2026-11-10T20:00:00Z"))

    db = mock<GtfsDbService>()
    cacheManager = mockInMemoryCacheable()
    syncService = mock<GtfsSyncService>()

    gtfsService = new GtfsService(
      feedContext,
      new FeedCacheService(cacheManager, feedContext),
      db,
      syncService,
      mock<GtfsRealtimeService>(),
      mock<GtfsMetricsService>(),
      dateTime,
      mockDeep<PinoLogger>(),
    )
  })

  it("invalidates feed metadata caches after a successful sync", async () => {
    await gtfsService.sync()

    expect(syncService.import).toHaveBeenCalledOnce()
    expect(cacheManager.delete).toHaveBeenCalledWith("testfeed-agencyBounds")
    expect(cacheManager.delete).toHaveBeenCalledWith("testfeed-feedInfo")
    expect(cacheManager.delete).toHaveBeenCalledWith("testfeed-lastSync")
  })

  describe("getRoutesForStop", () => {
    it("groups reverse route names into outbound and inbound services", async () => {
      db.query.mockResolvedValue({
        rows: [
          {
            route_id: "20T0017C7",
            route_ids: ["20T0017C7"],
            route_name: "C7",
            route_long_name:
              "Gijon (Sanz Crespo)                     -San Esteban",
            stop_name: "Oviedo",
            direction: "inbound",
            route_color: "#ED7D31",
            headsigns: ["San Esteban", "CIVIS"],
          },
          {
            route_id: "20T0018C7",
            route_ids: ["20T0018C7"],
            route_name: "C7",
            route_long_name:
              "San Esteban                     -Gijon (Sanz Crespo)",
            stop_name: "Oviedo",
            direction: "outbound",
            route_color: "#ED7D31",
            headsigns: ["Oviedo", null],
          },
          {
            route_id: "20T0021C7",
            route_ids: ["20T0021C7"],
            route_name: "C7",
            route_long_name: "Oviedo                                  -Trubia",
            stop_name: "Oviedo",
            direction: null,
            route_color: "#ED7D31",
            headsigns: ["Cudillero", "Pravia", "Trubia"],
          },
          {
            route_id: "20T0022C7",
            route_ids: ["20T0022C7"],
            route_name: "C7",
            route_long_name: "Trubia                                  -Oviedo",
            stop_name: "Oviedo",
            direction: null,
            route_color: "#ED7D31",
            headsigns: ["Oviedo", null],
          },
        ],
        rowCount: 2,
      })

      await expect(gtfsService.getRoutesForStop("15211")).resolves.toEqual([
        {
          routeId: "20T0017C7",
          routeIds: ["20T0017C7", "20T0021C7"],
          name: "C7",
          direction: "outbound",
          color: "ED7D31",
          headsigns: ["Cudillero", "Pravia", "San Esteban", "Trubia"],
        },
        {
          routeId: "20T0018C7",
          routeIds: ["20T0018C7", "20T0022C7"],
          name: "C7",
          direction: "inbound",
          color: "ED7D31",
          headsigns: ["Oviedo"],
        },
      ])
      expect(cacheManager.get).toHaveBeenCalledWith(
        "testfeed-routesForStop-v7-15211",
      )
    })

    it("keeps C6 short-turn variants in the correct direction at intermediate stops", async () => {
      db.query.mockResolvedValue({
        rows: [
          {
            route_id: "20T0015C6",
            route_ids: ["20T0015C6"],
            route_name: "C6",
            route_long_name: "Oviedo - L'infiestu Apd",
            stop_name: "Pola de Siero",
            direction: null,
            route_color: "#579BE2",
            headsigns: ["Infiesto Apeadero", "Nava", "Pola de Siero"],
          },
          {
            route_id: "20T0016C6",
            route_ids: ["20T0016C6"],
            route_name: "C6",
            route_long_name: "L'infiestu Apd - Oviedo",
            stop_name: "Pola de Siero",
            direction: null,
            route_color: "#579BE2",
            headsigns: ["Oviedo"],
          },
          {
            route_id: "20T0025C6",
            route_ids: ["20T0025C6"],
            route_name: "C6",
            route_long_name: "Nava - El Berrón",
            stop_name: "Pola de Siero",
            direction: null,
            route_color: "#579BE2",
            headsigns: ["El Berrón"],
          },
          {
            route_id: "20T0026C6",
            route_ids: ["20T0026C6"],
            route_name: "C6",
            route_long_name: "El Berrón - Nava",
            stop_name: "Pola de Siero",
            direction: null,
            route_color: "#579BE2",
            headsigns: ["Nava", "Pola de Siero"],
          },
          {
            route_id: "20T0109C6",
            route_ids: ["20T0109C6"],
            route_name: "C6",
            route_long_name: "El Berrón - L'infiestu Apd",
            stop_name: "Pola de Siero",
            direction: null,
            route_color: "#579BE2",
            headsigns: ["Infiesto Apeadero"],
          },
          {
            route_id: "20T0110C6",
            route_ids: ["20T0110C6"],
            route_name: "C6",
            route_long_name: "L'infiestu Apd - El Berrón",
            stop_name: "Pola de Siero",
            direction: null,
            route_color: "#579BE2",
            headsigns: ["El Berrón"],
          },
          {
            route_id: "20T0114C6",
            route_ids: ["20T0114C6"],
            route_name: "C6",
            route_long_name: "El Berrón - Nava",
            stop_name: "Pola de Siero",
            direction: null,
            route_color: "#579BE2",
            headsigns: ["Nava"],
          },
          {
            route_id: "20T0115C6",
            route_ids: ["20T0115C6"],
            route_name: "C6",
            route_long_name: "El Berrón - L'infiestu Apd",
            stop_name: "Pola de Siero",
            direction: null,
            route_color: "#579BE2",
            headsigns: ["Infiesto Apeadero"],
          },
          {
            route_id: "20T0120C6",
            route_ids: ["20T0120C6"],
            route_name: "C6",
            route_long_name: "L'infiestu Apd - El Berrón",
            stop_name: "Pola de Siero",
            direction: null,
            route_color: "#579BE2",
            headsigns: ["El Berrón"],
          },
        ],
        rowCount: 9,
      })

      await expect(gtfsService.getRoutesForStop("05513")).resolves.toEqual([
        {
          routeId: "20T0015C6",
          routeIds: [
            "20T0015C6",
            "20T0026C6",
            "20T0109C6",
            "20T0114C6",
            "20T0115C6",
          ],
          name: "C6",
          direction: "outbound",
          color: "579BE2",
          headsigns: ["Infiesto Apeadero", "Nava", "Pola de Siero"],
        },
        {
          routeId: "20T0016C6",
          routeIds: ["20T0016C6", "20T0025C6", "20T0110C6", "20T0120C6"],
          name: "C6",
          direction: "inbound",
          color: "579BE2",
          headsigns: ["El Berrón", "Oviedo"],
        },
      ])
    })

    it("merges short-turn routes with the same destination", async () => {
      db.query.mockResolvedValue({
        rows: [
          {
            route_id: "20T0009C4",
            route_ids: ["20T0009C4"],
            route_name: "C4",
            route_long_name:
              "Gijon (Sanz Crespo)                     -Cudillero",
            stop_name: "Candás",
            direction: "inbound",
            route_color: "#E93CAC",
            headsigns: ["Avilés", "Candás", "Cudillero", "Pravia"],
          },
          {
            route_id: "20T0010C4",
            route_ids: ["20T0010C4"],
            route_name: "C4",
            route_long_name:
              "Cudillero                               -Gijon (Sanz Crespo)",
            stop_name: "Candás",
            direction: "outbound",
            route_color: "#E93CAC",
            headsigns: ["Gijón-Sanz Crespo"],
          },
          {
            route_id: "20T0023C4",
            route_ids: ["20T0023C4"],
            route_name: "C4",
            route_long_name: "Candás                                  -Aviles",
            stop_name: "Candás",
            direction: "outbound",
            route_color: "#E93CAC",
            headsigns: ["Avilés"],
          },
        ],
        rowCount: 3,
      })

      await expect(gtfsService.getRoutesForStop("05211")).resolves.toEqual([
        {
          routeId: "20T0009C4",
          routeIds: ["20T0009C4", "20T0023C4"],
          name: "C4",
          direction: "outbound",
          color: "E93CAC",
          headsigns: ["Avilés", "Candás", "Cudillero", "Pravia"],
        },
        {
          routeId: "20T0010C4",
          routeIds: ["20T0010C4"],
          name: "C4",
          direction: "inbound",
          color: "E93CAC",
          headsigns: ["Gijón-Sanz Crespo"],
        },
      ])
      expect(cacheManager.get).toHaveBeenCalledWith(
        "testfeed-routesForStop-v7-05211",
      )
    })

    it("uses each trip's terminal stop when GTFS headsigns are missing", async () => {
      db.query.mockResolvedValue({
        rows: [
          {
            route_id: "20T0009C4",
            route_ids: ["20T0009C4"],
            route_name: "C4",
            route_long_name: null,
            stop_name: null,
            direction: null,
            route_color: "#E93CAC",
            headsigns: ["Avilés", "Cudillero", "Pravia", null],
          },
        ],
        rowCount: 1,
      })

      await expect(gtfsService.getRoutesForStop("15410")).resolves.toEqual([
        {
          routeId: "20T0009C4",
          routeIds: ["20T0009C4"],
          name: "C4",
          direction: null,
          color: "E93CAC",
          headsigns: ["Avilés", "Cudillero", "Pravia"],
        },
      ])
      expect(cacheManager.get).toHaveBeenCalledWith(
        "testfeed-routesForStop-v7-15410",
      )
      const [query, parameters] = db.query.mock.calls[0]
      expect(query).not.toContain(":stopId!")
      expect(query).toContain("WHERE stop_times.stop_id = $1")
      expect(query).not.toContain("stop_id = :$1")
      expect(parameters).toEqual(["15410"])
    })

    it("sorts routes by name and each route's headsigns", async () => {
      db.query.mockResolvedValue({
        rows: [
          {
            route_id: "route-c10",
            route_ids: ["route-c10"],
            route_name: "C10",
            route_long_name: null,
            stop_name: null,
            direction: null,
            route_color: null,
            headsigns: ["Trubia", "Avilés"],
          },
          {
            route_id: "route-c2",
            route_ids: ["route-c2"],
            route_name: "C2",
            route_long_name: null,
            stop_name: null,
            direction: null,
            route_color: null,
            headsigns: ["Pola de Siero", "Nava"],
          },
          {
            route_id: "route-c1",
            route_ids: ["route-c1"],
            route_name: "C1",
            route_long_name: null,
            stop_name: null,
            direction: null,
            route_color: null,
            headsigns: ["Oviedo"],
          },
        ],
        rowCount: 3,
      })

      await expect(gtfsService.getRoutesForStop("stop")).resolves.toEqual([
        {
          routeId: "route-c1",
          routeIds: ["route-c1"],
          name: "C1",
          direction: null,
          color: null,
          headsigns: ["Oviedo"],
        },
        {
          routeId: "route-c2",
          routeIds: ["route-c2"],
          name: "C2",
          direction: null,
          color: null,
          headsigns: ["Nava", "Pola de Siero"],
        },
        {
          routeId: "route-c10",
          routeIds: ["route-c10"],
          name: "C10",
          direction: null,
          color: null,
          headsigns: ["Avilés", "Trubia"],
        },
      ])
      expect(cacheManager.get).toHaveBeenCalledWith(
        "testfeed-routesForStop-v7-stop",
      )
    })
  })

  describe("getScheduleForRouteAtStop", () => {
    it("caches the schedule for a route-stop pair", async () => {
      db.query.mockResolvedValue({ rows: [{ trip_id: "G1" }], rowCount: 1 })

      const first = await gtfsService.getScheduleForRouteAtStop(
        "Green-B",
        "70107",
        0,
      )
      const second = await gtfsService.getScheduleForRouteAtStop(
        "Green-B",
        "70107",
        0,
      )

      expect(db.query).toHaveBeenCalledOnce()
      expect(second).toEqual(first)
    })

    it("does not share a cached schedule between pairs whose IDs join to the same string", async () => {
      db.query
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [{ trip_id: "G1" }], rowCount: 1 })

      const scheduleForUnknownPair =
        await gtfsService.getScheduleForRouteAtStop("Green", "B-70107", 0)
      const scheduleForRealPair = await gtfsService.getScheduleForRouteAtStop(
        "Green-B",
        "70107",
        0,
      )

      expect(scheduleForUnknownPair).toEqual([])
      expect(scheduleForRealPair).toEqual([{ trip_id: "G1" }])
    })
  })
})
