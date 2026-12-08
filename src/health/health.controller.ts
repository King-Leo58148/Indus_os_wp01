import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../rbac/decorators';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  @Public()
  @Get()
  @ApiOperation({ summary: 'Service liveness check' })
  check() {
    return {
      status: 'ok',
      service: 'indus-os-backend',
      timestamp: new Date().toISOString(),
    };
  }
}
