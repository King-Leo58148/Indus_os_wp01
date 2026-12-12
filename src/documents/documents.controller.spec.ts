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

  function makeFakeStreamAndRes() {
    const streamHandlers: Record<string, (...args: unknown[]) => void> = {};
    const stream = {
      on: jest.fn((event: string, handler: (...args: unknown[]) => void) => {
        streamHandlers[event] = handler;
        return stream;
      }),
      pipe: jest.fn(),
    };
    const resHandlers: Record<string, (...args: unknown[]) => void> = {};
    const res = {
      set: jest.fn(),
      attachment: jest.fn(),
      end: jest.fn(),
      writableEnded: false,
      on: jest.fn((event: string, handler: (...args: unknown[]) => void) => {
        resHandlers[event] = handler;
        return res;
      }),
    };
    return { stream, res, streamHandlers, resHandlers };
  }

  it('download sets Content-Type/Content-Length, sets the attachment filename, and pipes the stream to the response', async () => {
    const { stream, res } = makeFakeStreamAndRes();
    mockDocumentsService.getDownloadStream.mockResolvedValue({
      stream,
      mimeType: 'application/pdf',
      sizeBytes: 42,
      originalFilename: 'a.pdf',
    });

    await controller.download('doc-1', res as never);

    expect(res.set).toHaveBeenCalledWith(
      expect.objectContaining({ 'Content-Type': 'application/pdf', 'Content-Length': '42' }),
    );
    expect(res.set.mock.calls[0][0]).not.toHaveProperty('Content-Disposition');
    expect(res.attachment).toHaveBeenCalledWith('a.pdf');
    expect(stream.pipe).toHaveBeenCalledWith(res);
  });

  it('download attaches an error handler to the stream that ends the response instead of crashing', async () => {
    const { stream, res, streamHandlers } = makeFakeStreamAndRes();
    mockDocumentsService.getDownloadStream.mockResolvedValue({
      stream,
      mimeType: 'application/pdf',
      sizeBytes: 42,
      originalFilename: 'a.pdf',
    });

    await controller.download('doc-1', res as never);

    expect(stream.on).toHaveBeenCalledWith('error', expect.any(Function));
    expect(() => streamHandlers.error(new Error('boom'))).not.toThrow();
    expect(res.end).toHaveBeenCalled();
  });

  it('download destroys the stream when the client disconnects', async () => {
    const destroy = jest.fn();
    const { stream, res, resHandlers } = makeFakeStreamAndRes();
    (stream as { destroy?: jest.Mock }).destroy = destroy;
    mockDocumentsService.getDownloadStream.mockResolvedValue({
      stream,
      mimeType: 'application/pdf',
      sizeBytes: 42,
      originalFilename: 'a.pdf',
    });

    await controller.download('doc-1', res as never);

    expect(res.on).toHaveBeenCalledWith('close', expect.any(Function));
    resHandlers.close();
    expect(destroy).toHaveBeenCalled();
  });

  it('decide calls service.decide with the authenticated user id, param id, and dto', async () => {
    mockDocumentsService.decide.mockResolvedValue({ id: 'approval-1' });
    const dto = { decision: 'APPROVED' };

    await controller.decide(reqWithUser('approver-1'), 'doc-1', dto as never);

    expect(mockDocumentsService.decide).toHaveBeenCalledWith('approver-1', 'doc-1', dto);
  });
});
