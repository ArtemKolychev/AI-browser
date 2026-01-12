import winston from 'winston';
import fs from 'fs';
import {config} from './config';

// Safe JSON stringify that handles circular references
function safeStringify(obj: any, indent?: number): string {
  const seen = new WeakSet();
  return JSON.stringify(
    obj,
    (key, value) => {
      // Skip problematic keys from axios errors
      if (['socket', 'request', 'response', 'config', '_httpMessage'].includes(key)) {
        return undefined;
      }
      // Handle circular references
      if (typeof value === 'object' && value !== null) {
        if (seen.has(value)) {
          return '[Circular]';
        }
        seen.add(value);
      }
      // Handle Error objects
      if (value instanceof Error) {
        return {
          name: value.name,
          message: value.message,
          stack: value.stack,
        };
      }
      return value;
    },
    indent,
  );
}

// Ensure logs directory exists
const logsDir = config.storage.logsDir;
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.splat(),
  winston.format.json(),
);

export const logger = winston.createLogger({
  level: config.logging.level,
  format: logFormat,
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          let msg = `${timestamp} [${level}]: ${message}`;
          if (Object.keys(meta).length > 0) {
            try {
              msg += ` ${safeStringify(meta)}`;
            } catch (e) {
              msg += ` [Error serializing: ${e}]`;
            }
          }
          return msg;
        }),
      ),
    }),
    // Debug level logs - detailed information for debugging
    new winston.transports.File({
      filename: `${config.storage.logsDir}/debug.log`,
      level: 'debug',
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const safeObj: any = { timestamp, level, message };
          if (Object.keys(meta).length > 0) {
            try {
              Object.assign(safeObj, JSON.parse(safeStringify(meta)));
            } catch (e) {
              safeObj.metaError = 'Serialization failed';
            }
          }
          return JSON.stringify(safeObj);
        }),
      ),
    }),
    // Info level logs - general information and tool execution
    new winston.transports.File({
      filename: `${config.storage.logsDir}/info.log`,
      level: 'info',
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const safeObj: any = { timestamp, level, message };
          if (Object.keys(meta).length > 0) {
            try {
              Object.assign(safeObj, JSON.parse(safeStringify(meta)));
            } catch (e) {
              safeObj.metaError = 'Serialization failed';
            }
          }
          return JSON.stringify(safeObj);
        }),
      ),
    }),
    // Warning level logs - warnings and potential issues
    new winston.transports.File({
      filename: `${config.storage.logsDir}/warning.log`,
      level: 'warn',
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const safeObj: any = { timestamp, level, message };
          if (Object.keys(meta).length > 0) {
            try {
              Object.assign(safeObj, JSON.parse(safeStringify(meta)));
            } catch (e) {
              safeObj.metaError = 'Serialization failed';
            }
          }
          return JSON.stringify(safeObj);
        }),
      ),
    }),
    // Error level logs - errors and exceptions
    new winston.transports.File({
      filename: `${config.storage.logsDir}/error.log`,
      level: 'error',
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const safeObj: any = { timestamp, level, message };
          if (Object.keys(meta).length > 0) {
            try {
              Object.assign(safeObj, JSON.parse(safeStringify(meta)));
            } catch (e) {
              safeObj.metaError = 'Serialization failed';
            }
          }
          return JSON.stringify(safeObj);
        }),
      ),
    }),
    // Combined log - all levels
    new winston.transports.File({
      filename: `${config.storage.logsDir}/combined.log`,
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const safeObj: any = { timestamp, level, message };
          if (Object.keys(meta).length > 0) {
            try {
              Object.assign(safeObj, JSON.parse(safeStringify(meta)));
            } catch (e) {
              safeObj.metaError = 'Serialization failed';
            }
          }
          return JSON.stringify(safeObj);
        }),
      ),
    }),
  ],
});
