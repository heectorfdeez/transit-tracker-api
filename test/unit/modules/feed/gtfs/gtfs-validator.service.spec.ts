import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GtfsValidatorService } from "src/modules/feed/modules/gtfs/sync/gtfs-validator.service"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

describe("GtfsValidatorService", () => {
  let directory: string
  let service: GtfsValidatorService

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "gtfs-validator-service-test-"))
    service = new GtfsValidatorService()
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it("reports the row when calendar.txt is missing a required end_date", async () => {
    await writeFile(
      join(directory, "calendar.txt"),
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nweekday,1,1,1,1,1,0,0,20260101,\n",
    )

    await expect(service.validateFeed(directory)).resolves.toEqual({
      isValid: false,
      errors: ["calendar.txt row 2 is missing required end_date"],
    })
  })

  it("accepts end_date when the CSV header has trailing whitespace", async () => {
    await writeFile(
      join(directory, "calendar.txt"),
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date   \nweekday,1,1,1,1,1,0,0,20260101,20260101   \n",
    )

    await expect(service.validateFeed(directory)).resolves.toEqual({
      isValid: true,
      errors: [],
    })
  })
})
