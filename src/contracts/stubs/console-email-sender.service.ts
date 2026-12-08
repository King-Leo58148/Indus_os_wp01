import { Injectable, Logger } from '@nestjs/common';
import { EmailMessage, IEmailSender } from '../interfaces';

/**
 * Local development email adapter. Logs verification/reset tokens
 * to the terminal so Auth flows can be tested without Brevo/SMTP.
 */
@Injectable()
export class ConsoleEmailSenderService implements IEmailSender {
  private readonly logger = new Logger(ConsoleEmailSenderService.name);

  async send(message: EmailMessage): Promise<void> {
    this.logger.log(
      `[DEV EMAIL] To: ${message.to} | Subject: ${message.subject} | Body: ${message.textBody}`,
    );
  }
}
