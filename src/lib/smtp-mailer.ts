import tls from 'node:tls';

export type SmtpFailurePhase =
  | 'validation'
  | 'configuration'
  | 'tls_connect'
  | 'greeting'
  | 'ehlo'
  | 'auth'
  | 'mail_from'
  | 'recipient'
  | 'data_command'
  | 'data_transfer';

export class SmtpDeliveryError extends Error {
  readonly phase: SmtpFailurePhase;
  readonly code?: string;

  constructor(phase: SmtpFailurePhase, code?: string) {
    super('SMTP delivery failed.');
    this.name = 'SmtpDeliveryError';
    this.phase = phase;
    this.code = code && /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined;
  }
}

type SmtpConfig = {
  host: string;
  port: number;
  username: string;
  password: string;
  from: string;
};

function safeErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined;
}

export function parseSmtpReply(buffer: string): number | null {
  const lines = buffer.split(/\r?\n/);
  const finalLine = [...lines].reverse().find(line => /^\d{3} /.test(line));
  return finalLine ? Number(finalLine.slice(0, 3)) : null;
}

function getSmtpConfig(): SmtpConfig {
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const username = process.env.SMTP_USER;
  const password = process.env.SMTP_PASS?.replace(/\s+/g, '');
  const from = process.env.SMTP_FROM || username;

  if (process.env.SMTP_SECURE !== 'true' || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !username || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username) || !password || !from || /[\r\n]/.test(from)) {
    throw new SmtpDeliveryError('configuration');
  }
  return { host, port, username, password, from };
}

function readReply(socket: tls.TLSSocket, phase: SmtpFailurePhase): Promise<number> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('timeout', onTimeout);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(new SmtpDeliveryError(phase, safeErrorCode(error)));
    };
    const onTimeout = () => {
      cleanup();
      reject(new SmtpDeliveryError(phase, 'ETIMEDOUT'));
    };
    const onData = (chunk: Buffer | string) => {
      buffer += chunk.toString();
      const code = parseSmtpReply(buffer);
      if (code === null) return;
      cleanup();
      resolve(code);
    };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('timeout', onTimeout);
  });
}

async function command(
  socket: tls.TLSSocket,
  value: string,
  expected: number | number[],
  phase: SmtpFailurePhase
) {
  const response = readReply(socket, phase);
  try {
    socket.write(value + '\r\n');
  } catch (error) {
    throw new SmtpDeliveryError(phase, safeErrorCode(error));
  }
  const code = await response;
  const accepted = Array.isArray(expected) ? expected : [expected];
  if (!accepted.includes(code)) throw new SmtpDeliveryError(phase, String(code));
}

function encodeHeader(value: string) {
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

export async function sendProfessionalInviteEmail(to: string, professionalName: string, inviteUrl: string, expiresInHours: number) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || /[\r\n]/.test(professionalName) || /[\r\n]/.test(inviteUrl)) {
    throw new SmtpDeliveryError('validation');
  }

  let config: SmtpConfig;
  try {
    config = getSmtpConfig();
  } catch (error) {
    if (error instanceof SmtpDeliveryError) throw error;
    throw new SmtpDeliveryError('configuration', safeErrorCode(error));
  }

  const socket = tls.connect({
    host: config.host,
    port: config.port,
    servername: config.host,
    rejectUnauthorized: true
  });
  socket.setTimeout(15000);

  // Register the greeting listener before TLS completes so a fast server greeting
  // cannot arrive between secureConnect and listener registration.
  const greetingReply = readReply(socket, 'greeting');
  void greetingReply.catch(() => undefined);

  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        socket.off('secureConnect', onSecureConnect);
        socket.off('error', onError);
        socket.off('timeout', onTimeout);
      };
      const onError = (error: Error) => {
        cleanup();
        reject(new SmtpDeliveryError('tls_connect', safeErrorCode(error)));
      };
      const onTimeout = () => {
        cleanup();
        reject(new SmtpDeliveryError('tls_connect', 'ETIMEDOUT'));
      };
      const onSecureConnect = () => {
        cleanup();
        resolve();
      };
      socket.once('secureConnect', onSecureConnect);
      socket.once('error', onError);
      socket.once('timeout', onTimeout);
    });

    const greeting = await greetingReply;
    if (greeting !== 220) throw new SmtpDeliveryError('greeting', String(greeting));
    await command(socket, 'EHLO useagendeai.local', 250, 'ehlo');
    await command(socket, 'AUTH LOGIN', 334, 'auth');
    await command(socket, Buffer.from(config.username).toString('base64'), 334, 'auth');
    await command(socket, Buffer.from(config.password).toString('base64'), 235, 'auth');
    await command(socket, `MAIL FROM:<${config.username}>`, 250, 'mail_from');
    await command(socket, `RCPT TO:<${to}>`, [250, 251], 'recipient');
    await command(socket, 'DATA', 354, 'data_command');

    const body = [
      `Olá, ${professionalName}!`,
      '',
      'Você foi convidado(a) para acessar sua agenda na UseAgendeAI.',
      'Para criar sua senha e ativar seu acesso individual, abra o link abaixo:',
      '',
      inviteUrl,
      '',
      `Este convite expira em ${expiresInHours} horas e só pode ser utilizado uma vez.`,
      'Se você não esperava este convite, ignore esta mensagem.'
    ].join('\r\n');
    const message = [
      `From: ${config.from}`,
      `To: ${to}`,
      `Subject: ${encodeHeader('Seu acesso profissional à UseAgendeAI')}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      body
    ].join('\r\n').replace(/(^|\r\n)\./g, '$1..');

    const dataReply = readReply(socket, 'data_transfer');
    try {
      socket.write(message + '\r\n.\r\n');
    } catch (error) {
      throw new SmtpDeliveryError('data_transfer', safeErrorCode(error));
    }
    const sent = await dataReply;
    if (sent !== 250) throw new SmtpDeliveryError('data_transfer', String(sent));
  } finally {
    socket.end();
  }
}
