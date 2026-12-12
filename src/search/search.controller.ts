import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { SearchQueryDto } from './dto/search.dto';
import { SearchService } from './search.service';

@ApiTags('Search')
@ApiBearerAuth()
@Controller('search')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get()
  @ApiOperation({
    summary:
      'Permission-filtered search over documents and (via a stub today) Dev 2/3 entities',
  })
  search(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query() query: SearchQueryDto,
  ) {
    return this.searchService.search(req.user.userId, req.user.permissions, query);
  }
}
