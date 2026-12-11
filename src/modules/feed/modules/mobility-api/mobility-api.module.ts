import { Module } from "@nestjs/common"
import { DateTimeModule } from "src/modules/datetime/datetime.module"
import { FeedCacheModule } from "../feed-cache/feed-cache.module"
import { MobilityApiService } from "./mobility-api.service"

@Module({
  imports: [FeedCacheModule, DateTimeModule],
  providers: [MobilityApiService],
  exports: [MobilityApiService],
})
export class MobilityApiModule {}
