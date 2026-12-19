import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AdminModule } from './admin/admin.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { CommunicationModule } from './communication/communication.module';
import { ContractsModule } from './contracts/contracts.module';
import { DashboardsModule } from './dashboards/dashboards.module';
import { DocumentsModule } from './documents/documents.module';
import { EngineeringModule } from './engineering/engineering.module';
import { EventsModule } from './events/events.module';
import { HealthController } from './health/health.controller';
import { NotificationsModule } from './notifications/notifications.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProjectsModule } from './projects/projects.module';
import { QaModule } from './qa/qa.module';
import { ProductsModule } from './products/products.module';
import { JwtAuthGuard } from './rbac/guards/jwt-auth.guard';
import { PermissionsGuard } from './rbac/guards/permissions.guard';
import { ScopeGuard } from './rbac/guards/scope.guard';
import { RbacModule } from './rbac/rbac.module';
import { ReportingModule } from './reporting/reporting.module';
import { ReleasesModule } from './releases/releases.module';
import { SearchModule } from './search/search.module';
import { StorageModule } from './storage/storage.module';
import { TasksModule } from './tasks/tasks.module';
import { UsersModule } from './users/users.module';
import { WebhooksModule } from './webhooks/webhooks.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('JWT_SECRET', 'dev-only-change-in-env'),
        signOptions: {
          expiresIn: Number(config.get('JWT_ACCESS_TTL_SECONDS', 900)),
        },
      }),
    }),
    PrismaModule,
    ContractsModule,
    AuditModule,
    EventsModule,
    RbacModule,
    AuthModule,
    UsersModule,
    NotificationsModule,
    StorageModule,
    DocumentsModule,
    AdminModule,
    SearchModule,
    CommunicationModule,
    ProjectsModule,
    ProductsModule,
    EngineeringModule,
    QaModule,
    ReleasesModule,
    DashboardsModule,
    TasksModule,
    WebhooksModule,
    ReportingModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_GUARD, useClass: ScopeGuard },
  ],
})
export class AppModule {}
