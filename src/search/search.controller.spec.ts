import { SearchController } from './search.controller';

describe('SearchController', () => {
  const mockSearchService = { search: jest.fn() };
  let controller: SearchController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new SearchController(mockSearchService as never);
  });

  it('search calls service.search with the authenticated user id, permissions, and query', async () => {
    mockSearchService.search.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    const req = { user: { userId: 'user-1', permissions: ['documents:view'] } } as never;
    const query = { q: 'policy', page: 1, pageSize: 20 };

    await controller.search(req, query as never);

    expect(mockSearchService.search).toHaveBeenCalledWith('user-1', ['documents:view'], query);
  });
});
