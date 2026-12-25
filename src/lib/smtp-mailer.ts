import tls from 'node:tls';

type SmtpConfig = {
  host: string;
  port: number;
  username: string;
  password: string;
  from: string;
};

function getSmtpConfig(): SmtpConfig {
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const username = process.env.SMTP_USER;
  const password = process.env.SMTP_PASS?.replace(/\s+/g, '');
  const from = process.env.SMTP_FROM || username;

  if (process.env.SMTP_SECURE !== 'true' || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !username || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username) || !password || !from || /[\r\n]/.test(from)) {
    throw new Error('SMTP is not configured for secure delivery.');
  }
  return { host, port, username, password, from };
}

function readReply(socket: tls.TLSSocket): Promise<{ code: number; text: string }> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('timeout', onTimeout);
    };
    const onError = (error: Error) => { cleanup(); reject(error); };
    const onTimeout = () => { cleanup(); reject(new Error('SMTP response timed out.')); };
    const onData = (chunk: Buffer | string) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      const finalLine = [...lines].reverse().find(line => /^\d{3} /.test(line));
      if (!finalLine) return;
      cleanup();
      resolve({ code: Number(finalLine.slice(0, 3)), text: lines.filter(Boolean).join('\n') });
    };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('timeout', onTimeout);
  });
}

async function command(socket: tls.TLSSocket, value: string, expected: number | number[]) {
  const response = readReply(socket);
  socket.write(value + '\r\n');
  const result = await response;
  const accepted = Array.isArray(expected) ? expected : [expected];
  if (!accepted.includes(result.code)) throw new Error(`SMTP command rejected with code ${result.code}.`);
  return result;
}

function encodeHeader(value: string) {
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

export async function sendProfessionalInviteEmail(to: string, professionalName: string, inviteUrl: string, expiresInHours: number) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || /[\r\n]/.test(professionalName) || /[\r\n]/.test(inviteUrl)) {
    throw new Error('Invalid invitation email content.');
  }
  const config = getSmtpConfig();
  const socket = tls.connect({
    host: config.host,
    port: config.port,
    servername: config.host,
    rejectUnauthorized: true
  });
  socket.setTimeout(15000);
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('secureConnect', resolve);
      socket.once('error', reject);
    });
    const greeting = await readReply(socket);
    if (greeting.code !== 220) throw new Error('SMTP server did not accept the connection.');
    await command(socket, 'EHLO useagendeai.local', 250);
    await command(socket, 'AUTH LOGIN', 334);
    await command(socket, Buffer.from(config.username).toString('base64'), 334);
    await command(socket, Buffer.from(config.password).toString('base64'), 235);
    await command(socket, `MAIL FROM:<${config.username}>`, 250);
    await command(socket, `RCPT TO:<${to}>`, [250, 251]);
    await command(socket, 'DATA', 354);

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
    const dataReply = readReply(socket);
    socket.write(message + '\r\n.\r\n');
    const sent = await dataReply;
    if (sent.code !== 250) throw new Error(`SMTP message rejected with code ${sent.code}.`);
    await command(socket, 'QUIT', 221);
  } finally {
    socket.end();
  }
}
