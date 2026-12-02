import 'dotenv/config';
import pino from 'pino';
import { createApp } from './app.js';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

if (!process.env.PUSH_API_KEY) {
  logger.warn('PUSH_API_KEY no definida: /send acepta requests sin autenticación');
}

const app = createApp({ logger });
const port = process.env.PORT || 3338;

const server = app.listen(port, () => {
  logger.info(`Push API escuchando en :${port}`);
});

function shutdown(signal) {
  logger.info(`${signal} recibido: cerrando tras terminar los envíos en curso`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 120_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
