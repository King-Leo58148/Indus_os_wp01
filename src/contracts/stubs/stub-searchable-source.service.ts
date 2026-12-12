import { Injectable } from '@nestjs/common';
import { ISearchableSourcePort, SearchResultItem } from '../interfaces';

/**
 * Temporary Phase 0-3 stub for Dev 2/3 entities (tasks, projects, products,
 * etc). Returns no results until Dev 2/3's real providers are swapped in
 * during Phase 4 integration — this keeps /search safe to call standalone
 * without ever fabricating cross-domain matches.
 */
@Injectable()
export class StubSearchableSourceService implements ISearchableSourcePort {
  async search(
    _query: string,
    _requesterUserId: string,
  ): Promise<SearchResultItem[]> {
    return [];
  }
}
