import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MeetingsService } from './meetings.service';

describe('MeetingsService', () => {
  const mockPrisma = {
    meeting: { create: jest.fn(), findMany: jest.fn(), count: jest.fn(), findUnique: jest.fn() },
    actionItem: { create: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  };
  const mockTaskLink = { taskExists: jest.fn() };
  let service: MeetingsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new MeetingsService(mockPrisma as never, mockTaskLink as never);
  });

  describe('create', () => {
    it('creates a meeting with nested participants when provided', async () => {
      mockPrisma.meeting.create.mockResolvedValue({ id: 'meet-1' });

      await service.create('user-1', {
        title: 'Sprint Review',
        scheduledAt: '2026-02-01T10:00:00.000Z',
        participantUserIds: ['user-2', 'user-3'],
      });

      expect(mockPrisma.meeting.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          title: 'Sprint Review',
          createdByUserId: 'user-1',
          scheduledAt: new Date('2026-02-01T10:00:00.000Z'),
          participants: { create: [{ userId: 'user-2' }, { userId: 'user-3' }] },
        }),
        include: { participants: true },
      });
    });

    it('omits the participants relation entirely when none are given', async () => {
      mockPrisma.meeting.create.mockResolvedValue({ id: 'meet-1' });

      await service.create('user-1', { title: 'Standup', scheduledAt: '2026-02-01T10:00:00.000Z' });

      expect(mockPrisma.meeting.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ participants: undefined }),
        include: { participants: true },
      });
    });
  });

  describe('findById', () => {
    it('throws NotFoundException for a nonexistent meeting', async () => {
      mockPrisma.meeting.findUnique.mockResolvedValue(null);

      await expect(service.findById('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('addActionItem', () => {
    it('creates the action item when no task link is given', async () => {
      mockPrisma.meeting.findUnique.mockResolvedValue({ id: 'meet-1' });
      mockPrisma.actionItem.create.mockResolvedValue({ id: 'ai-1' });

      await service.addActionItem('meet-1', { description: 'Follow up' });

      expect(mockTaskLink.taskExists).not.toHaveBeenCalled();
      expect(mockPrisma.actionItem.create).toHaveBeenCalledWith({
        data: {
          meetingId: 'meet-1',
          description: 'Follow up',
          assigneeUserId: undefined,
          dueDate: undefined,
          linkedTaskId: undefined,
        },
      });
    });

    it('validates a linkedTaskId via ITaskLinkPort before creating', async () => {
      mockPrisma.meeting.findUnique.mockResolvedValue({ id: 'meet-1' });
      mockTaskLink.taskExists.mockResolvedValue(true);
      mockPrisma.actionItem.create.mockResolvedValue({ id: 'ai-1' });

      await service.addActionItem('meet-1', { description: 'Follow up', linkedTaskId: 'task-1' });

      expect(mockTaskLink.taskExists).toHaveBeenCalledWith('task-1');
      expect(mockPrisma.actionItem.create).toHaveBeenCalled();
    });

    it('throws BadRequestException when the linked task does not exist', async () => {
      mockPrisma.meeting.findUnique.mockResolvedValue({ id: 'meet-1' });
      mockTaskLink.taskExists.mockResolvedValue(false);

      await expect(
        service.addActionItem('meet-1', { description: 'Follow up', linkedTaskId: 'task-1' }),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrisma.actionItem.create).not.toHaveBeenCalled();
    });

    it('throws NotFoundException instead of creating when the meeting does not exist', async () => {
      mockPrisma.meeting.findUnique.mockResolvedValue(null);

      await expect(service.addActionItem('missing', { description: 'x' })).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('updateActionItem', () => {
    it('updates status without requiring a task link check', async () => {
      mockPrisma.actionItem.findUnique.mockResolvedValue({ id: 'ai-1' });
      mockPrisma.actionItem.update.mockResolvedValue({ id: 'ai-1', status: 'DONE' });

      await service.updateActionItem('ai-1', { status: 'DONE' as never });

      expect(mockTaskLink.taskExists).not.toHaveBeenCalled();
      expect(mockPrisma.actionItem.update).toHaveBeenCalledWith({
        where: { id: 'ai-1' },
        data: { status: 'DONE', linkedTaskId: undefined },
      });
    });

    it('throws NotFoundException for a nonexistent action item', async () => {
      mockPrisma.actionItem.findUnique.mockResolvedValue(null);

      await expect(service.updateActionItem('missing', {})).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when the new linkedTaskId does not exist', async () => {
      mockPrisma.actionItem.findUnique.mockResolvedValue({ id: 'ai-1' });
      mockTaskLink.taskExists.mockResolvedValue(false);

      await expect(
        service.updateActionItem('ai-1', { linkedTaskId: 'task-1' }),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrisma.actionItem.update).not.toHaveBeenCalled();
    });
  });
});
