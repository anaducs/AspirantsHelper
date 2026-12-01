import pino from 'pino';

/**
 * Create a structured JSON logger with strict redaction of sensitive headers and secrets.
 */
export function createLogger(level = 'info', destination) {
  return pino(
    {
      level,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
          '*.password',
          '*.token',
          '*.refreshToken',
          '*.accessToken',
          '*.secret',
          '*.signedUrl'
        ],
        censor: '[REDACTED]'
      }
    },
    destination
  );
}
