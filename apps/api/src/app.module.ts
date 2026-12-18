import { BookingsService } from "./bookings.service";
import { AvailabilityService } from "./availability.service";
import { MeetingTypesService, databasePath } from "./meeting-types.service";
import { Module } from "@nestjs/common";
import { ServeStaticModule } from "@nestjs/serve-static";
import { resolve } from "node:path";
import { ApiModule } from "./generated/api.module";
import { HealthApi } from "./generated/api";
import { Health } from "./generated/models";

class HealthService extends HealthApi {
  health(): Health {
    return { status: "ok" };
  }
}

@Module({})
export class AppModule {
  static register(path: string) {
    return {
      module: AppModule,
      imports: [
        ApiModule.forRoot({
          apiImplementations: {
            availabilityApi: AvailabilityService,
            bookingsApi: BookingsService,
            healthApi: HealthService,
            meetingTypesApi: MeetingTypesService,
          },
          providers: [{ provide: databasePath, useValue: path }],
        }),
        ...(process.env.WEB_ROOT
          ? [
              ServeStaticModule.forRoot({
                rootPath: resolve(process.env.WEB_ROOT),
                exclude: ["/api/{*path}"],
              }),
            ]
          : []),
      ],
    };
  }
}
