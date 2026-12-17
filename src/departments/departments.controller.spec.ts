import { DepartmentsController } from './departments.controller';

describe('DepartmentsController', () => {
  const mockDepartmentsService = {
    findAll: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
  };
  let controller: DepartmentsController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new DepartmentsController(mockDepartmentsService as never);
  });

  it('findAll calls service.findAll', async () => {
    mockDepartmentsService.findAll.mockResolvedValue([]);
    await controller.findAll();
    expect(mockDepartmentsService.findAll).toHaveBeenCalledWith();
  });

  it('create calls service.create with the dto', async () => {
    mockDepartmentsService.create.mockResolvedValue({});
    const dto = { name: 'Engineering' };

    await controller.create(dto as never);

    expect(mockDepartmentsService.create).toHaveBeenCalledWith(dto);
  });

  it('update calls service.update with the param id and dto', async () => {
    mockDepartmentsService.update.mockResolvedValue({});
    const dto = { name: 'New' };

    await controller.update('dept-1', dto as never);

    expect(mockDepartmentsService.update).toHaveBeenCalledWith('dept-1', dto);
  });

  it('remove calls service.remove with the param id', async () => {
    mockDepartmentsService.remove.mockResolvedValue(undefined);

    await controller.remove('dept-1');

    expect(mockDepartmentsService.remove).toHaveBeenCalledWith('dept-1');
  });
});
