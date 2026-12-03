'use strict';

const { NON_WORKING_DAYS, TIME_ZONE } = require('../config/constants');

const dateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit',
  weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23',
});

function partsAtManila(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('nowManila must be a valid date or timestamp.');
  const parts = Object.fromEntries(dateTimeFormatter.formatToParts(date).map(({ type, value: part }) => [type, part]));
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    weekday: parts.weekday,
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second),
  };
}

function dateKey({ year, month, day }) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseClock(value, fallback) {
  const text = typeof value === 'string' ? value : fallback;
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text || '');
  if (!match) throw new TypeError(`Invalid cutoff time: ${text}`);
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3] || 0);
  if (hours > 23 || minutes > 59 || seconds > 59) throw new TypeError(`Invalid cutoff time: ${text}`);
  return hours * 3600 + minutes * 60 + seconds;
}

function getNextWorkingDay(dayParts, nonWorkingDays) {
  // Using UTC for date arithmetic avoids dependence on the host machine timezone;
  // only the date parts originate from Asia/Manila.
  const cursor = new Date(Date.UTC(dayParts.year, dayParts.month - 1, dayParts.day));
  for (let attempts = 0; attempts < 370; attempts += 1) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    const day = cursor.getUTCDate();
    const weekday = cursor.getUTCDay();
    const key = dateKey({ year, month, day });
    if (weekday !== 0 && weekday !== 6 && !nonWorkingDays.has(key)) return key;
  }
  throw new Error('Could not find the next working day in the configured calendar.');
}

function evaluateCutoff(nowManila = new Date(), settings = {}) {
  const local = partsAtManila(nowManila);
  const key = dateKey(local);
  const extraDays = Array.isArray(settings.nonWorkingDays) ? settings.nonWorkingDays : [];
  const nonWorkingDays = new Set([...NON_WORKING_DAYS, ...extraDays]);
  const startSeconds = parseClock(settings.cutoff_start, '08:30:00');
  const endSeconds = parseClock(settings.cutoff_end, '12:00:00');
  if (startSeconds >= endSeconds) throw new RangeError('cutoff_start must be earlier than cutoff_end.');

  const weekdayNumber = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[local.weekday];
  let reason = 'OPEN';
  if (weekdayNumber === 0 || weekdayNumber === 6) reason = 'WEEKEND';
  else if (nonWorkingDays.has(key)) reason = 'NON_WORKING_DAY';
  else {
    const seconds = local.hour * 3600 + local.minute * 60 + local.second;
    // Treat the configured end minute as inclusive through 12:00:59, matching
    // the stated 12:01 PM queuing rule. Before the start, requests count today.
    if (seconds > endSeconds + 59) reason = 'AFTER_CUTOFF';
  }

  const queued = reason !== 'OPEN';
  return Object.freeze({
    status: queued ? 'QUEUED_NEXT_DAY' : 'OPEN',
    reason,
    nextWorkingDay: queued ? getNextWorkingDay(local, nonWorkingDays) : null,
  });
}

module.exports = { evaluateCutoff, getNextWorkingDay, partsAtManila, TIME_ZONE };
