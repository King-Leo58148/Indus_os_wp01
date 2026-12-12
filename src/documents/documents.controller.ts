import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { RequirePermissions } from '../rbac/decorators';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  CreateDocumentDto,
  DecideApprovalDto,
  ListDocumentsQueryDto,
  UpdateDocumentDto,
} from './dto/documents.dto';
import { DocumentsService } from './documents.service';

@ApiTags('Documents')
@ApiBearerAuth()
@Controller('documents')
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  @Post()
  @RequirePermissions('documents:create')
  create(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateDocumentDto,
  ) {
    return this.documentsService.create(req.user.userId, dto);
  }

  @Get()
  @RequirePermissions('documents:view')
  findAll(@Query() query: ListDocumentsQueryDto) {
    return this.documentsService.findAll(query);
  }

  @Get(':id')
  @RequirePermissions('documents:view')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.documentsService.findById(id);
  }

  @Patch(':id')
  @RequirePermissions('documents:create')
  update(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDocumentDto,
  ) {
    return this.documentsService.update(req.user.userId, id, dto);
  }

  @Post(':id/versions')
  @RequirePermissions('documents:create')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024 } }))
  addVersion(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('file is required');
    return this.documentsService.addVersion(req.user.userId, id, {
      buffer: file.buffer,
      originalFilename: file.originalname,
      mimeType: file.mimetype,
    });
  }

  @Get(':id/download')
  @RequirePermissions('documents:view')
  async download(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const file = await this.documentsService.getDownloadStream(id);
    res.set({
      'Content-Type': file.mimeType,
      'Content-Length': String(file.sizeBytes),
    });
    res.attachment(file.originalFilename);

    file.stream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    res.on('close', () => {
      const stream = file.stream as NodeJS.ReadableStream & { destroy?: () => void };
      if (typeof stream.destroy === 'function') stream.destroy();
    });
    file.stream.pipe(res);
  }

  @Post(':id/approvals')
  @RequirePermissions('documents:approve')
  decide(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideApprovalDto,
  ) {
    return this.documentsService.decide(req.user.userId, id, dto);
  }
}
