import { ReportingController } from './reporting.controller';

describe('ReportingController', () => {
  const mockReportingService = {
    getWorkload: jest.fn(),
    getProjectHealth: jest.fn(),
  };
  let controller: ReportingController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new ReportingController(mockReportingService as never);
  });

  it('getWorkload calls service.getWorkload', async () => {
    mockReportingService.getWorkload.mockResolvedValue([]);

    await controller.getWorkload();

    expect(mockReportingService.getWorkload).toHaveBeenCalledWith();
  });

  it('getProjectHealth calls service.getProjectHealth', async () => {
    mockReportingService.getProjectHealth.mockResolvedValue([]);

    await controller.getProjectHealth();

    expect(mockReportingService.getProjectHealth).toHaveBeenCalledWith();
  });
});
