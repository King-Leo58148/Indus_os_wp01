import { AuditController } from './audit.controller';

describe('AuditController', () => {
  const mockAuditService = {
    findAll: jest.fn(),
  };
  let controller: AuditController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new AuditController(mockAuditService as never);
  });

  it('findAll calls service.findAll with the query', async () => {
    mockAuditService.findAll.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    const query = { page: 1, pageSize: 20, actionType: 'DOCUMENT_APPROVED' };

    await controller.findAll(query as never);

    expect(mockAuditService.findAll).toHaveBeenCalledWith(query);
  });
});
