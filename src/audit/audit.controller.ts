import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../rbac/decorators';
import { AuditService } from './audit.service';
import { ListAuditQueryDto } from './dto/audit.dto';

@ApiTags('Audit')
@ApiBearerAuth()
@Controller('audit')
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @RequirePermissions('audit:view')
  @ApiOperation({ summary: 'Query audit log events (scoped filtering & pagination)' })
  findAll(@Query() query: ListAuditQueryDto) {
    return this.auditService.findAll(query);
  }
}
