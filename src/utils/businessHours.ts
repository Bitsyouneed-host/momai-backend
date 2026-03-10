/**
 * Business Hours Utility
 * Parses Google Places opening hours and determines when to schedule calls
 */

interface DayHours {
  day: number; // 0 = Sunday, 1 = Monday, etc.
  open: { hour: number; minute: number };
  close: { hour: number; minute: number };
}

interface BusinessHoursResult {
  isOpenNow: boolean;
  nextOpenTime: Date | null;
  todayHours: string | null;
}

const DAYS_OF_WEEK = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/**
 * Parse time string like "9:00 AM" or "5:30 PM" to hours and minutes
 */
function parseTime(timeStr: string): { hour: number; minute: number } | null {
  const match = timeStr.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (!match) return null;

  let hour = parseInt(match[1], 10);
  const minute = parseInt(match[2], 10);
  const period = match[3].toUpperCase();

  if (period === "PM" && hour !== 12) {
    hour += 12;
  } else if (period === "AM" && hour === 12) {
    hour = 0;
  }

  return { hour, minute };
}

/**
 * Parse a weekday text line like "Monday: 9:00 AM – 5:00 PM" or "Monday: Closed"
 */
function parseWeekdayLine(
  line: string,
): { day: number; hours: DayHours | null } | null {
  // Find day name
  const dayMatch = line.match(/^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday):/i);
  if (!dayMatch) return null;

  const dayName = dayMatch[1];
  const dayIndex = DAYS_OF_WEEK.findIndex(
    (d) => d.toLowerCase() === dayName.toLowerCase(),
  );

  if (dayIndex === -1) return null;

  // Check if closed
  if (line.toLowerCase().includes("closed")) {
    return { day: dayIndex, hours: null };
  }

  // Parse hours - handle format like "9:00 AM – 5:00 PM"
  const hoursMatch = line.match(
    /(\d{1,2}:\d{2}\s*(?:AM|PM))\s*[–-]\s*(\d{1,2}:\d{2}\s*(?:AM|PM))/i,
  );
  if (!hoursMatch) return null;

  const open = parseTime(hoursMatch[1]);
  const close = parseTime(hoursMatch[2]);

  if (!open || !close) return null;

  return {
    day: dayIndex,
    hours: {
      day: dayIndex,
      open,
      close,
    },
  };
}

/**
 * Parse all weekday text lines into a structured format
 */
function parseAllHours(weekdayText: string[]): Map<number, DayHours | null> {
  const hoursMap = new Map<number, DayHours | null>();

  for (const line of weekdayText) {
    const parsed = parseWeekdayLine(line);
    if (parsed) {
      hoursMap.set(parsed.day, parsed.hours);
    }
  }

  return hoursMap;
}

/**
 * Check if current time is within business hours
 */
function isTimeWithinHours(
  now: Date,
  hours: DayHours,
): boolean {
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const openMinutes = hours.open.hour * 60 + hours.open.minute;
  const closeMinutes = hours.close.hour * 60 + hours.close.minute;

  return currentMinutes >= openMinutes && currentMinutes < closeMinutes;
}

/**
 * Get the next time the business will be open
 */
function getNextOpenTime(
  now: Date,
  hoursMap: Map<number, DayHours | null>,
): Date | null {
  const currentDay = now.getDay();
  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  // Check each day for the next 7 days
  for (let offset = 0; offset < 7; offset++) {
    const checkDay = (currentDay + offset) % 7;
    const hours = hoursMap.get(checkDay);

    if (!hours) continue; // Closed this day

    const openMinutes = hours.open.hour * 60 + hours.open.minute;
    const closeMinutes = hours.close.hour * 60 + hours.close.minute;

    if (offset === 0) {
      // Today - check if we can still make it
      if (currentMinutes < openMinutes) {
        // Not open yet today, schedule for opening time
        const nextOpen = new Date(now);
        nextOpen.setHours(hours.open.hour, hours.open.minute, 0, 0);
        return nextOpen;
      } else if (currentMinutes < closeMinutes) {
        // Currently open!
        return null; // null means open now
      }
      // Already closed today, check tomorrow
    } else {
      // Future day - schedule for opening time
      const nextOpen = new Date(now);
      nextOpen.setDate(nextOpen.getDate() + offset);
      nextOpen.setHours(hours.open.hour, hours.open.minute, 0, 0);
      return nextOpen;
    }
  }

  return null; // No open hours found
}

/**
 * Analyze business hours and return scheduling information
 */
export function analyzeBusinessHours(
  weekdayText: string[] | undefined,
  isOpenNow?: boolean,
): BusinessHoursResult {
  const now = new Date();

  // If no hours data, assume we can call now
  if (!weekdayText || weekdayText.length === 0) {
    return {
      isOpenNow: true,
      nextOpenTime: null,
      todayHours: null,
    };
  }

  const hoursMap = parseAllHours(weekdayText);
  const currentDay = now.getDay();
  const todayHoursData = hoursMap.get(currentDay);

  // Get today's hours string
  const todayHoursLine = weekdayText.find((line) =>
    line.toLowerCase().startsWith(DAYS_OF_WEEK[currentDay].toLowerCase()),
  );
  const todayHours = todayHoursLine
    ? todayHoursLine.replace(/^[A-Za-z]+:\s*/, "")
    : null;

  // Determine if open now
  let openNow = false;
  if (typeof isOpenNow === "boolean") {
    openNow = isOpenNow;
  } else if (todayHoursData) {
    openNow = isTimeWithinHours(now, todayHoursData);
  }

  // Get next open time if not open now
  let nextOpenTime: Date | null = null;
  if (!openNow) {
    nextOpenTime = getNextOpenTime(now, hoursMap);
  }

  return {
    isOpenNow: openNow,
    nextOpenTime,
    todayHours,
  };
}

/**
 * Get the scheduled call time based on business hours
 * Returns null if should call immediately
 */
export function getScheduledCallTime(
  weekdayText: string[] | undefined,
  isOpenNow?: boolean,
): Date | null {
  const analysis = analyzeBusinessHours(weekdayText, isOpenNow);

  if (analysis.isOpenNow) {
    return null; // Call immediately
  }

  return analysis.nextOpenTime;
}

/**
 * Format a scheduled time for display
 */
export function formatScheduledTime(date: Date): string {
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow = date.toDateString() === tomorrow.toDateString();

  const timeStr = date.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

  if (isToday) {
    return `today at ${timeStr}`;
  } else if (isTomorrow) {
    return `tomorrow at ${timeStr}`;
  } else {
    const dayStr = date.toLocaleDateString("en-US", {
      weekday: "long",
      month: "short",
      day: "numeric",
    });
    return `${dayStr} at ${timeStr}`;
  }
}
