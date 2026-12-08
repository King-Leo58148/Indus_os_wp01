import { Global, Module } from '@nestjs/common';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { PermissionsGuard } from './guards/permissions.guard';
import { ScopeGuard } from './guards/scope.guard';

@Global()
@Module({
  providers: [JwtAuthGuard, PermissionsGuard, ScopeGuard],
  exports: [JwtAuthGuard, PermissionsGuard, ScopeGuard],
})
export class RbacModule {}
