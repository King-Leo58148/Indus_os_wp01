import { AdminController } from './admin.controller';

describe('AdminController', () => {
  const mockAdminService = {
    listRoles: jest.fn(),
    createRole: jest.fn(),
    updateRolePermissions: jest.fn(),
    getHealth: jest.fn(),
    listIntegrations: jest.fn(),
    getSettings: jest.fn(),
    updateSettings: jest.fn(),
  };
  let controller: AdminController;

  const reqWithUser = (userId: string) => ({ user: { userId } } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new AdminController(mockAdminService as never);
  });

  it('listRoles calls service.listRoles', async () => {
    mockAdminService.listRoles.mockResolvedValue([]);
    await controller.listRoles();
    expect(mockAdminService.listRoles).toHaveBeenCalledWith();
  });

  it('createRole calls service.createRole with the authenticated user id and dto', async () => {
    mockAdminService.createRole.mockResolvedValue({});
    const dto = { name: 'REVIEWER' };

    await controller.createRole(reqWithUser('admin-1'), dto as never);

    expect(mockAdminService.createRole).toHaveBeenCalledWith('admin-1', dto);
  });

  it('updateRolePermissions calls service.updateRolePermissions with user id, param id, and dto', async () => {
    mockAdminService.updateRolePermissions.mockResolvedValue({});
    const dto = { permissionCodes: ['audit:view'] };

    await controller.updateRolePermissions(reqWithUser('admin-1'), 'role-1', dto as never);

    expect(mockAdminService.updateRolePermissions).toHaveBeenCalledWith('admin-1', 'role-1', dto);
  });

  it('getHealth calls service.getHealth', async () => {
    mockAdminService.getHealth.mockResolvedValue({ status: 'ok' });
    await controller.getHealth();
    expect(mockAdminService.getHealth).toHaveBeenCalledWith();
  });

  it('listIntegrations calls service.listIntegrations', async () => {
    mockAdminService.listIntegrations.mockResolvedValue([]);
    await controller.listIntegrations();
    expect(mockAdminService.listIntegrations).toHaveBeenCalledWith();
  });

  it('getSettings calls service.getSettings', async () => {
    mockAdminService.getSettings.mockResolvedValue({});
    await controller.getSettings();
    expect(mockAdminService.getSettings).toHaveBeenCalledWith();
  });

  it('updateSettings calls service.updateSettings with the authenticated user id and dto', async () => {
    mockAdminService.updateSettings.mockResolvedValue({});
    const dto = { settings: { maintenanceMode: true } };

    await controller.updateSettings(reqWithUser('admin-1'), dto as never);

    expect(mockAdminService.updateSettings).toHaveBeenCalledWith('admin-1', dto);
  });
});
