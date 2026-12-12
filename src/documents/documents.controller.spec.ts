import { BadRequestException } from '@nestjs/common';
import { DocumentsController } from './documents.controller';

describe('DocumentsController', () => {
  const mockDocumentsService = {
    create: jest.fn(),
    findAll: jest.fn(),
    findById: jest.fn(),
    update: jest.fn(),
    addVersion: jest.fn(),
    getDownloadStream: jest.fn(),
    decide: jest.fn(),
  };
  let controller: DocumentsController;

  const reqWithUser = (userId: string) => ({ user: { userId } } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new DocumentsController(mockDocumentsService as never);
  });

  it('create calls service.create with the authenticated user id and dto', async () => {
    mockDocumentsService.create.mockResolvedValue({ id: 'doc-1' });
    const dto = { title: 'Policy' };

    await controller.create(reqWithUser('user-1'), dto as never);

    expect(mockDocumentsService.create).toHaveBeenCalledWith('user-1', dto);
  });

  it('findAll calls service.findAll with the query', async () => {
    mockDocumentsService.findAll.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    const query = { page: 1, pageSize: 20 };

    await controller.findAll(query as never);

    expect(mockDocumentsService.findAll).toHaveBeenCalledWith(query);
  });

  it('findOne calls service.findById with the param id', async () => {
    mockDocumentsService.findById.mockResolvedValue({ id: 'doc-1' });

    await controller.findOne('doc-1');

    expect(mockDocumentsService.findById).toHaveBeenCalledWith('doc-1');
  });

  it('update calls service.update with the authenticated user id, param id, and dto', async () => {
    mockDocumentsService.update.mockResolvedValue({ id: 'doc-1' });
    const dto = { title: 'New title' };

    await controller.update(reqWithUser('user-1'), 'doc-1', dto as never);

    expect(mockDocumentsService.update).toHaveBeenCalledWith('user-1', 'doc-1', dto);
  });

  it('addVersion throws BadRequestException when no file is attached', () => {
    expect(() =>
      controller.addVersion(reqWithUser('user-1'), 'doc-1', undefined),
    ).toThrow(BadRequestException);

    expect(mockDocumentsService.addVersion).not.toHaveBeenCalled();
  });

  it("addVersion calls service.addVersion with the authenticated user id, param id, and the uploaded file's buffer/originalname/mimetype", async () => {
    mockDocumentsService.addVersion.mockResolvedValue({ versionNumber: 1 });
    const file = {
      buffer: Buffer.from('bytes'),
      originalname: 'a.pdf',
      mimetype: 'application/pdf',
    } as Express.Multer.File;

    await controller.addVersion(reqWithUser('user-1'), 'doc-1', file);

    expect(mockDocumentsService.addVersion).toHaveBeenCalledWith('user-1', 'doc-1', {
      buffer: file.buffer,
      originalFilename: file.originalname,
      mimeType: file.mimetype,
    });
  });

  it('download sets Content-Type/Content-Disposition and pipes the stream to the response', async () => {
    const pipe = jest.fn();
    mockDocumentsService.getDownloadStream.mockResolvedValue({
      stream: { pipe },
      mimeType: 'application/pdf',
      sizeBytes: 42,
      originalFilename: 'a.pdf',
    });
    const res = { set: jest.fn() } as never;

    await controller.download('doc-1', res);

    expect((res as { set: jest.Mock }).set).toHaveBeenCalledWith(
      expect.objectContaining({
        'Content-Type': 'application/pdf',
        'Content-Disposition': expect.stringContaining('a.pdf'),
        'Content-Length': '42',
      }),
    );
    expect(pipe).toHaveBeenCalledWith(res);
  });

  it('decide calls service.decide with the authenticated user id, param id, and dto', async () => {
    mockDocumentsService.decide.mockResolvedValue({ id: 'approval-1' });
    const dto = { decision: 'APPROVED' };

    await controller.decide(reqWithUser('approver-1'), 'doc-1', dto as never);

    expect(mockDocumentsService.decide).toHaveBeenCalledWith('approver-1', 'doc-1', dto);
  });
});
