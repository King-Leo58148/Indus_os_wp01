import { ForbiddenException } from '@nestjs/common';
import { UsersController } from './users.controller';

describe('UsersController', () => {
  const mockUsersService = {
    getMe: jest.fn(),
    inviteUser: jest.fn(),
    updateStatus: jest.fn(),
    revokeSession: jest.fn(),
  };
  let controller: UsersController;

  const reqWith = (userId: string, permissions: string[] = []) =>
    ({ user: { userId, permissions } } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new UsersController(mockUsersService as never);
  });

  it('getMe forwards the authenticated user id to the service', async () => {
    mockUsersService.getMe.mockResolvedValue({ id: 'user-1' });

    await controller.getMe(reqWith('user-1'));

    expect(mockUsersService.getMe).toHaveBeenCalledWith('user-1');
  });

  it('inviteUser forwards the inviter id and dto to the service', async () => {
    mockUsersService.inviteUser.mockResolvedValue({ id: 'user-2' });
    const dto = { email: 'new@indus.os' };

    await controller.inviteUser(reqWith('user-1'), dto as never);

    expect(mockUsersService.inviteUser).toHaveBeenCalledWith('user-1', dto);
  });

  it('updateStatus forwards the actor id, target id, and dto to the service', async () => {
    mockUsersService.updateStatus.mockResolvedValue({ id: 'user-2', status: 'SUSPENDED' });
    const dto = { status: 'SUSPENDED' };

    await controller.updateStatus(reqWith('user-1'), 'user-2', dto as never);

    expect(mockUsersService.updateStatus).toHaveBeenCalledWith('user-1', 'user-2', dto);
  });

  describe('revokeSession', () => {
    it('allows a user to revoke their own session without users:manage', async () => {
      mockUsersService.revokeSession.mockResolvedValue({ success: true });

      await controller.revokeSession(reqWith('user-1', []), 'user-1', 'session-1');

      expect(mockUsersService.revokeSession).toHaveBeenCalledWith('user-1', 'user-1', 'session-1');
    });

    it('allows a user with users:manage to revoke someone else\'s session', async () => {
      mockUsersService.revokeSession.mockResolvedValue({ success: true });

      await controller.revokeSession(reqWith('admin-1', ['users:manage']), 'user-2', 'session-1');

      expect(mockUsersService.revokeSession).toHaveBeenCalledWith('admin-1', 'user-2', 'session-1');
    });

    it('throws ForbiddenException for a different user without users:manage', () => {
      expect(() =>
        controller.revokeSession(reqWith('user-1', []), 'user-2', 'session-1'),
      ).toThrow(ForbiddenException);
      expect(mockUsersService.revokeSession).not.toHaveBeenCalled();
    });
  });
});
