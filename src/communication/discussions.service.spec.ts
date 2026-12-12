import { NotFoundException } from '@nestjs/common';
import { DiscussionsService } from './discussions.service';

describe('DiscussionsService', () => {
  const mockPrisma = {
    discussion: { create: jest.fn(), findMany: jest.fn(), count: jest.fn(), findUnique: jest.fn() },
    comment: { create: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  };
  let service: DiscussionsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DiscussionsService(mockPrisma as never);
  });

  describe('create', () => {
    it('creates a discussion with the caller as creator', async () => {
      mockPrisma.discussion.create.mockResolvedValue({ id: 'disc-1' });

      await service.create('user-1', { title: 'Topic' });

      expect(mockPrisma.discussion.create).toHaveBeenCalledWith({
        data: { title: 'Topic', createdByUserId: 'user-1' },
      });
    });
  });

  describe('findById', () => {
    it('throws NotFoundException when the discussion does not exist', async () => {
      mockPrisma.discussion.findUnique.mockResolvedValue(null);

      await expect(service.findById('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('addComment', () => {
    it('adds a comment after confirming the discussion exists', async () => {
      mockPrisma.discussion.findUnique.mockResolvedValue({ id: 'disc-1' });
      mockPrisma.comment.create.mockResolvedValue({ id: 'comment-1' });

      await service.addComment('user-1', 'disc-1', { body: 'Nice point' });

      expect(mockPrisma.comment.create).toHaveBeenCalledWith({
        data: { discussionId: 'disc-1', authorUserId: 'user-1', body: 'Nice point' },
      });
    });

    it('throws NotFoundException instead of creating a comment on a missing discussion', async () => {
      mockPrisma.discussion.findUnique.mockResolvedValue(null);

      await expect(service.addComment('user-1', 'missing', { body: 'x' })).rejects.toThrow(
        NotFoundException,
      );
      expect(mockPrisma.comment.create).not.toHaveBeenCalled();
    });
  });

  describe('listComments', () => {
    it('paginates comments for an existing discussion', async () => {
      mockPrisma.discussion.findUnique.mockResolvedValue({ id: 'disc-1' });
      mockPrisma.comment.findMany.mockResolvedValue([{ id: 'comment-1' }]);
      mockPrisma.comment.count.mockResolvedValue(1);

      const result = await service.listComments('disc-1', { page: 1, pageSize: 20 });

      expect(result).toEqual({ items: [{ id: 'comment-1' }], total: 1, page: 1, pageSize: 20 });
    });
  });
});
