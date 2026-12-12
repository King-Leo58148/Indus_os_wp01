import { HealthController } from './health.controller';

describe('HealthController', () => {
  let controller: HealthController;

  beforeEach(() => {
    controller = new HealthController();
  });

  it('returns an ok status with the service name and an ISO timestamp', () => {
    const result = controller.check();

    expect(result.status).toBe('ok');
    expect(result.service).toBe('indus-os-backend');
    expect(new Date(result.timestamp).toISOString()).toBe(result.timestamp);
  });
});
