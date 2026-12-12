import { SearchService } from './search.service';

describe('SearchService', () => {
  const mockPrisma = {
    document: { findMany: jest.fn() },
  };
  const mockSearchableSource = { search: jest.fn() };
  let service: SearchService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SearchService(mockPrisma as never, mockSearchableSource as never);
  });

  it('searches documents when the caller has documents:view and merges in external results', async () => {
    mockPrisma.document.findMany.mockResolvedValue([
      {
        id: 'doc-1',
        title: 'Policy Handbook',
        description: 'HR policy',
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      },
    ]);
    mockSearchableSource.search.mockResolvedValue([
      {
        sourceType: 'task',
        id: 'task-1',
        title: 'Policy review task',
        snippet: null,
        updatedAt: '2026-01-03T00:00:00.000Z',
      },
    ]);

    const result = await service.search('user-1', ['documents:view'], {
      q: 'policy',
      page: 1,
      pageSize: 20,
    });

    expect(mockPrisma.document.findMany).toHaveBeenCalled();
    expect(result.total).toBe(2);
    // Most recently updated first.
    expect(result.items[0].sourceType).toBe('task');
    expect(result.items[1].sourceType).toBe('document');
  });

  it('skips the document source entirely when the caller lacks documents:view', async () => {
    mockSearchableSource.search.mockResolvedValue([]);

    const result = await service.search('user-1', [], { q: 'policy', page: 1, pageSize: 20 });

    expect(mockPrisma.document.findMany).not.toHaveBeenCalled();
    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
  });

  it('paginates the combined, sorted result set', async () => {
    mockPrisma.document.findMany.mockResolvedValue([
      { id: 'doc-1', title: 'A', description: null, updatedAt: new Date('2026-01-01T00:00:00.000Z') },
      { id: 'doc-2', title: 'B', description: null, updatedAt: new Date('2026-01-02T00:00:00.000Z') },
      { id: 'doc-3', title: 'C', description: null, updatedAt: new Date('2026-01-03T00:00:00.000Z') },
    ]);
    mockSearchableSource.search.mockResolvedValue([]);

    const result = await service.search('user-1', ['documents:view'], {
      q: 'x',
      page: 1,
      pageSize: 2,
    });

    expect(result.total).toBe(3);
    expect(result.items).toHaveLength(2);
    expect(result.items[0].id).toBe('doc-3');
    expect(result.items[1].id).toBe('doc-2');
  });
});
