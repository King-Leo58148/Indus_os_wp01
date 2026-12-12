import { Inject, Injectable } from '@nestjs/common';
import { ISearchableSourcePort, SearchResultItem } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { SearchQueryDto } from './dto/search.dto';

@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONTRACTS_TOKENS.SEARCHABLE_SOURCE_PORT)
    private readonly searchableSource: ISearchableSourcePort,
  ) {}

  async search(
    requesterUserId: string,
    requesterPermissions: string[],
    query: SearchQueryDto,
  ): Promise<{ items: SearchResultItem[]; total: number; page: number; pageSize: number }> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;

    const [documentResults, externalResults] = await Promise.all([
      requesterPermissions.includes('documents:view')
        ? this.searchDocuments(query.q)
        : Promise.resolve([]),
      this.searchableSource.search(query.q, requesterUserId),
    ]);

    const combined = [...documentResults, ...externalResults].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );

    const total = combined.length;
    const items = combined.slice((page - 1) * pageSize, (page - 1) * pageSize + pageSize);

    return { items, total, page, pageSize };
  }

  private async searchDocuments(q: string): Promise<SearchResultItem[]> {
    const documents = await this.prisma.document.findMany({
      where: {
        OR: [
          { title: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
        ],
      },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });

    return documents.map((doc) => ({
      sourceType: 'document',
      id: doc.id,
      title: doc.title,
      snippet: doc.description,
      updatedAt: doc.updatedAt.toISOString(),
    }));
  }
}
