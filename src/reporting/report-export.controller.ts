import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { RequirePermissions } from '../rbac/decorators';
import { CreateReportExportDto, ReportExportResponseDto } from './dto/report-export.dto';
import { ReportExportService } from './report-export.service';

type RequestWithUser = Request & { user: AuthenticatedUser };

@ApiTags('Reporting')
@ApiBearerAuth()
@Controller('reports/exports')
export class ReportExportController {
  constructor(private readonly exports: ReportExportService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('report.export')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: ReportExportResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid report type, format or date range' })
  @ApiConflictResponse({ description: 'Idempotency-Key reused with other details' })
  @ApiForbiddenResponse({ description: 'Missing report.export or global scope' })
  create(
    @Req() req: RequestWithUser,
    @Body() dto: CreateReportExportDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ReportExportResponseDto> {
    return this.exports.create(req.user, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Get(':id')
  @RequirePermissions('report.export')
  @ApiOkResponse({ type: ReportExportResponseDto })
  @ApiForbiddenResponse({ description: 'Missing report.export' })
  @ApiNotFoundResponse({ description: 'Export not found' })
  get(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ReportExportResponseDto> {
    return this.exports.get(req.user, id);
  }

  @Post(':id/retry')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('report.export')
  @ApiOkResponse({ type: ReportExportResponseDto })
  @ApiForbiddenResponse({ description: 'Missing report.export or global scope' })
  @ApiNotFoundResponse({ description: 'Failed export not found' })
  retry(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ReportExportResponseDto> {
    return this.exports.retry(req.user, id, { sourceIp: req.ip });
  }
}
